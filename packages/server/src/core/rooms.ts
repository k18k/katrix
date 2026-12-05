import { isObject, M, stringOrUndefined } from "@katrix/shared";
import { CLUSTER_RESYNC } from "#core/cluster.ts";
import { errors } from "#core/errors.ts";
import { eventIdOf, finalisePdu, roomVersionFeatures, splitStateKey, stateKey, toClientEvent, type PDU } from "#core/events.ts";
import {
  authEventKeys,
  authStateFromAuthEvents,
  checkAuth,
  getState,
  membershipOf,
  powerLevels,
  userLevel,
  type StateMap,
} from "#core/authrules.ts";
import { resolveState, type StateIds } from "#core/stateres.ts";
import type { Homeserver } from "#homeserver.ts";
import type { RowOf } from "#storage/database.ts";
import { RoomCaches } from "#core/rooms.cache.ts";
import { completePartialState, findCreateEvent, PARTIAL_REJECTION } from "#core/rooms.partial.ts";
import { storeEvent } from "#core/rooms.store.ts";
import { createRoom } from "#core/createroom.ts";
import type { MembershipService } from "#core/membership.ts";
import { canPeek, filterVisible } from "#core/visibility.ts";

export interface StoredEvent {
  pdu: PDU;
  stream: number;
  snapshot: number;
  txnId: string | null;
  txnToken: string | null;
  /** Membership of the viewing user at this event (set by `filterVisible`). */
  viewerMembership?: string;
  /** The event's predecessors were not all available when it was persisted. */
  gap?: boolean;
}

export interface EventDraft {
  type: string;
  content: Record<string, unknown>;
  state_key?: string;
  redacts?: string;
}

export interface Outlier {
  pdu: PDU;
  snapshot: number | null;
  rejected: string | null;
  softFailed: boolean;
}

export interface StateBefore {
  ids: StateIds;
  /** Snapshot ID when the state equals an existing snapshot (single predecessor). */
  snapshot: number | null;
}

export interface PersistOptions {
  /** Event created by this server (already authorised). */
  local?: boolean;
  txnId?: string;
  deviceId?: string;
  /** Explicit state before the event (e.g. from a send_join response or /state_ids). */
  stateBefore?: StateIds;
  /** Historical event fetched by backfill: placed before existing timeline, no state changes. */
  backfill?: boolean;
  /** For v12 rooms when the create event is not part of the current state yet. */
  createEvent?: PDU;
  /** Result of checking the restricted-join authorising server's signature. */
  joinAuthorisedSignatureValid?: boolean;
  /** Do not send this local event to other servers (they already have it). */
  noFederate?: boolean;
  /** Explicit stream position (used by backfill to preserve ordering). */
  stream?: number;
  /** Some prev_events are unknown (filled from remote state instead). */
  gap?: boolean;
}

export interface PersistResult {
  eventId: string;
  status: "persisted" | "soft_failed" | "rejected";
  reason?: string;
}

/** Thrown when the state before an event cannot be computed because predecessors are unknown. */
export class MissingStateError extends Error {
  readonly eventIds: string[];
  constructor(eventIds: string[]) {
    super(`Missing state for ${eventIds.join(", ")}`);
    this.eventIds = eventIds;
  }
}

const MAX_EVENT_SIZE = 65536;

/** Reject malformed power level content with 400 before it reaches the auth rules. */
export function validatePowerLevelContent(content: Record<string, unknown>, creators: Set<string>) {
  const check = (v: unknown) => {
    if (typeof v === "number" && Math.abs(v) > Number.MAX_SAFE_INTEGER) throw errors.badJson("Power level out of range");
  };
  for (const v of Object.values(content)) {
    if (isObject(v)) Object.values(v).forEach(check);
    else check(v);
  }
  if (isObject(content.users)) {
    for (const u of Object.keys(content.users)) if (creators.has(u)) throw errors.badJson("Room creators cannot be given a power level");
  }
}

export const txnTokenOf = (userId: string, deviceId: string) => `${userId}|${deviceId}`;

export class RoomService {
  private hs: Homeserver;
  private readonly caches = new RoomCaches();

  private localClusterMarker: unknown;

  constructor(hs: Homeserver, singleInstance: boolean) {
    this.hs = hs;
    // With a single instance, caches can never go stale and need no invalidation on lock.
    this.localClusterMarker = singleInstance ? hs.cluster : null;
    hs.cluster.subscribe("invalidate", (msg: { from: string; rooms?: string[]; events?: string[]; sharing?: boolean }) => {
      if (msg?.from !== hs.instanceId) this.caches.forget(msg);
    });
    hs.cluster.subscribe(CLUSTER_RESYNC, () => this.caches.forgetChangeable());
  }

  /** Serialise writes per room (cluster-wide) so forward extremities stay consistent. */
  async withLock<T>(roomId: string, fn: () => Promise<T>) {
    return this.hs.cluster.lock(`room:${roomId}`, async () => {
      // Another instance may have written to the room since our caches were filled.
      if (this.hs.cluster !== this.localClusterMarker) this.caches.forget({ rooms: [roomId] });
      return fn();
    });
  }

  /** Tell other instances to drop cached data. */
  invalidate(msg: { rooms?: string[]; events?: string[]; sharing?: boolean }) {
    // https://github.com/k18k/katrix/issues/125: background failures here were discarded with .catch(() => {}), so a lost publish or
    // federation update left no trace; they are logged now, and deliberate ones carry a ts-pro-exception.
    void this.hs.cluster
      .publish("invalidate", { ...msg, from: this.hs.instanceId })
      .catch((err) => this.hs.logger.warn("Cluster cache invalidation failed; other instances may serve stale state", err));
  }

  forgetEventCache(eventId: string) {
    this.caches.events.delete(eventId);
  }

  /** Drop all cached data for a room (after it was purged). */
  forgetRoom(roomId: string) {
    this.caches.forgetRoom(roomId);
  }

  async roomVersion(roomId: string) {
    const cached = this.caches.versions.get(roomId);
    if (cached) return cached;
    const room = await this.hs.db.findOne("rooms", [{ field: "room_id", value: roomId }]);
    if (!room) return null;
    this.caches.versions.set(roomId, room.room_version);
    return room.room_version;
  }

  async exists(roomId: string) {
    return (await this.roomVersion(roomId)) !== null;
  }

  rowToStored(row: RowOf<"events">) {
    // v12 create events carry no room_id in their PDU; add it back for local use.
    const pdu = row.json.room_id ? row.json : { ...row.json, room_id: row.room_id };
    return { pdu, stream: row.stream, snapshot: row.state_snapshot, txnId: row.txn_id, txnToken: row.txn_token, gap: !!row.gap };
  }

  async getEvent(eventId: string) {
    const cached = this.caches.events.get(eventId);
    if (cached) return cached;
    const row = await this.hs.db.findOne("events", [{ field: "event_id", value: eventId }]);
    if (!row) return null;
    const stored = this.rowToStored(row);
    this.caches.events.set(eventId, stored);
    return stored;
  }

  async getEvents(eventIds: string[]) {
    const out = new Map<string, StoredEvent>();
    const missing: string[] = [];
    for (const id of eventIds) {
      const c = this.caches.events.get(id);
      if (c) out.set(id, c);
      else missing.push(id);
    }
    for (let i = 0; i < missing.length; i += 500) {
      const rows = await this.hs.db.findMany("events", {
        where: [{ field: "event_id", operator: "in", value: missing.slice(i, i + 500) }],
      });
      for (const row of rows) {
        const stored = this.rowToStored(row);
        this.caches.events.set(row.event_id, stored);
        out.set(row.event_id, stored);
      }
    }
    return out;
  }

  async snapshotIds(snapshotId: number): Promise<Record<string, string>> {
    if (snapshotId === 0) return {};
    const cached = this.caches.snapshots.get(snapshotId);
    if (cached) return cached;
    const row = await this.hs.db.findOne("state_snapshots", [{ field: "id", value: snapshotId }]);
    const delta = (row?.state ?? {}) as Record<string, string>;
    const state = row?.prev ? { ...(await this.snapshotIds(row.prev)), ...delta } : delta;
    this.caches.snapshots.set(snapshotId, state);
    this.caches.snapshotDepths.set(snapshotId, row?.depth ?? 0);
    return state;
  }

  async stateAtSnapshot(snapshotId: number) {
    // State events may be outliers (e.g. state received when joining over federation).
    return this.stateIdsToMap(await this.snapshotIds(snapshotId));
  }

  async currentState(roomId: string) {
    const cached = this.caches.state.get(roomId);
    if (cached) return cached;
    const rows = await this.hs.db.findMany("current_state", { where: [{ field: "room_id", value: roomId }] });
    const events = await this.getPdus(rows.map((r) => r.event_id));
    const state: StateMap = new Map();
    for (const r of rows) {
      const ev = events.get(r.event_id);
      if (ev) state.set(stateKey(r.type, r.state_key), ev);
    }
    this.caches.state.set(roomId, state);
    return state;
  }

  async currentStateIds(roomId: string) {
    const ids: StateIds = {};
    for (const [k, ev] of await this.currentState(roomId)) ids[k] = ev.event_id!;
    return ids;
  }

  /** Forward extremities: the latest events in the room DAG, used as prev_events of new events. */
  async extremities(roomId: string) {
    const cached = this.caches.extremities.get(roomId);
    if (cached) return cached;
    const rows = await this.hs.db.findMany("forward_extremities", { where: [{ field: "room_id", value: roomId }] });
    const ids = rows.map((r) => r.event_id);
    this.caches.extremities.set(roomId, ids);
    return ids;
  }

  // ---------------------------------------------------------------------------
  // Event lookup across the timeline and the outlier store
  // ---------------------------------------------------------------------------

  async getOutlier(eventId: string) {
    const cached = this.caches.outliers.get(eventId);
    if (cached) return cached;
    const row = await this.hs.db.findOne("outliers", [{ field: "event_id", value: eventId }]);
    if (!row) return null;
    const pdu = row.json.room_id ? row.json : { ...row.json, room_id: row.room_id };
    const outlier: Outlier = { pdu, snapshot: row.state_snapshot, rejected: row.rejected, softFailed: !!row.soft_failed };
    this.caches.outliers.set(eventId, outlier);
    return outlier;
  }

  /** Any known PDU (timeline event or non-rejected outlier). */
  async getPdu(eventId: string) {
    const ev = await this.getEvent(eventId);
    if (ev) return ev.pdu;
    const o = await this.getOutlier(eventId);
    return o && !o.rejected ? o.pdu : null;
  }

  async getPdus(eventIds: string[]) {
    const out = new Map<string, PDU>();
    const timeline = await this.getEvents(eventIds);
    for (const [id, ev] of timeline) out.set(id, ev.pdu);
    for (const id of eventIds) {
      if (out.has(id)) continue;
      const o = await this.getOutlier(id);
      if (o && !o.rejected) out.set(id, o.pdu);
    }
    return out;
  }

  /** Whether we have seen this event at all (including rejected ones). */
  async knowsEvent(eventId: string) {
    return !!(await this.getEvent(eventId)) || !!(await this.getOutlier(eventId));
  }

  /** Snapshot ID of the state after an event, or null when the state is unknown. */
  async snapshotOf(eventId: string) {
    const ev = await this.getEvent(eventId);
    if (ev) return ev.snapshot;
    const o = await this.getOutlier(eventId);
    return o && !o.rejected && o.snapshot !== null ? o.snapshot : null;
  }

  async stateIdsToMap(ids: StateIds) {
    const events = await this.getPdus(Object.values(ids));
    const state: StateMap = new Map();
    for (const [k, id] of Object.entries(ids)) {
      const ev = events.get(id);
      if (ev) state.set(k, ev);
    }
    return state;
  }

  async createEventOf(roomId: string) {
    return getState(await this.currentState(roomId), M.ROOM.CREATE);
  }

  /**
   * State before an event with the given prev_events: the snapshot of a single
   * predecessor, or the resolution of several. Throws MissingStateError when a
   * predecessor's state is unknown.
   */
  async stateBefore(roomId: string, version: string, prevIds: string[], createEvent?: PDU) {
    if (prevIds.length === 0) return { ids: {}, snapshot: 0 };
    const snapshots: number[] = [];
    const missing: string[] = [];
    // A rejected predecessor contributes the state before it (i.e. its own predecessors' state).
    const queue = [...prevIds];
    const visited = new Set<string>();
    while (queue.length) {
      const id = queue.shift()!;
      if (visited.has(id) || visited.size > 200) continue;
      visited.add(id);
      const snap = await this.snapshotOf(id);
      if (snap !== null) {
        snapshots.push(snap);
        continue;
      }
      const o = await this.getOutlier(id);
      if (o?.rejected) {
        queue.push(...(o.pdu.prev_events ?? []).map(eventIdOf));
        continue;
      }
      missing.push(id);
    }
    if (missing.length) throw new MissingStateError(missing);
    if (snapshots.length === 0) throw new MissingStateError(prevIds);
    const unique = [...new Set(snapshots)];
    if (unique.length === 1) return { ids: await this.snapshotIds(unique[0]), snapshot: unique[0] };
    const sets = await Promise.all(unique.map((s) => this.snapshotIds(s)));
    const ids = await resolveState(
      sets,
      version,
      (eids) => this.getPdus(eids),
      createEvent ?? (version && roomVersionFeatures(version).v12 ? await this.createEventOf(roomId) : undefined),
    );
    return { ids, snapshot: null };
  }

  /** Validate, authorise, sign and persist a new local event. Returns the event ID. */
  async sendEvent(
    roomId: string,
    sender: string,
    draft: EventDraft,
    opts: { txnId?: string; deviceId?: string; skipAuth?: boolean; ts?: number } = {},
  ) {
    return this.withLock(roomId, async () => {
      if (opts.txnId && opts.deviceId) {
        const token = txnTokenOf(sender, opts.deviceId);
        const existing = await this.hs.db.findOne("events", [
          { field: "txn_id", value: opts.txnId },
          { field: "txn_token", value: token },
        ]);
        if (existing && existing.room_id === roomId) return existing.event_id as string;
      }
      const version = await this.roomVersion(roomId);
      if (!version) throw errors.notFound("Unknown room");
      const pdu = await this.buildLocalEvent(roomId, version, sender, draft, opts.skipAuth, opts.ts);
      const result = await this.persistEvent(roomId, version, pdu, { local: true, txnId: opts.txnId, deviceId: opts.deviceId });
      return result.eventId;
    });
  }

  /** Build and sign (but do not persist) a local event on top of the current forward extremities. */
  async buildLocalEvent(roomId: string, version: string, sender: string, draft: EventDraft, skipAuth = false, ts?: number) {
    const features = roomVersionFeatures(version);
    const extremities = await this.extremities(roomId);
    const prevs = [...(await this.getPdus(extremities)).values()].sort((a, b) => b.depth - a.depth).slice(0, 10);
    const prevIds = prevs.map((p) => p.event_id!);
    const before =
      prevIds.length === extremities.length
        ? await this.currentState(roomId)
        : await this.stateIdsToMap((await this.stateBefore(roomId, version, prevIds)).ids);
    const authEvents = authEventKeys({ ...draft, sender }, version)
      .map((k) => before.get(k)?.event_id)
      .filter((x): x is string => !!x);
    const depth = Math.min(prevs.reduce((m, p) => Math.max(m, p.depth), 0) + 1, Number.MAX_SAFE_INTEGER);
    const pdu: PDU = {
      room_id: roomId,
      sender,
      type: draft.type,
      content: draft.content,
      origin_server_ts: ts ?? Date.now(),
      depth,
      prev_events: prevIds,
      auth_events: authEvents,
    };
    if (draft.state_key !== undefined) pdu.state_key = draft.state_key;
    if (draft.redacts !== undefined) {
      if (features.v11) pdu.content = { ...pdu.content, redacts: draft.redacts };
      else pdu.redacts = draft.redacts;
    }
    if (features.legacyEventIds) {
      pdu.prev_events = pdu.prev_events.map((id) => [eventIdOf(id), {}] as const);
      pdu.auth_events = pdu.auth_events.map((id) => [eventIdOf(id), {}] as const);
    }
    if (!skipAuth) {
      if (features.v12) before.set(stateKey(M.ROOM.CREATE, ""), (await this.createEventOf(roomId))!);
      checkAuth(pdu, before, version);
    }
    if (Buffer.byteLength(JSON.stringify(pdu)) > MAX_EVENT_SIZE) throw errors.tooLarge("Event too large");
    return finalisePdu(pdu, version, this.hs.serverName, this.hs.signingKey);
  }

  /**
   * Persist an event (local or remote). Remote events are checked against their auth
   * events, the state before them and the current state (soft failure).
   */
  async persistEvent(roomId: string, version: string, pdu: PDU, opts: PersistOptions = {}): Promise<PersistResult> {
    const features = roomVersionFeatures(version);
    const eventId = pdu.event_id!;
    if (await this.getEvent(eventId)) return { eventId, status: "persisted" };
    const createEvent = features.v12
      ? pdu.type === M.ROOM.CREATE
        ? undefined
        : (opts.createEvent ?? (await this.createEventOf(roomId)) ?? (await findCreateEvent(this.hs, roomId)))
      : undefined;
    const prevIds = (pdu.prev_events ?? []).map(eventIdOf);

    if (!opts.local) {
      const reject = async (reason: string) => {
        await this.hs.db.upsert("outliers", {
          event_id: eventId,
          room_id: roomId,
          json: pdu,
          state_snapshot: null,
          rejected: reason,
          soft_failed: false,
        });
        this.caches.outliers.delete(eventId);
        return { eventId, status: "rejected" as const, reason };
      };
      // Auth against the event's own auth events.
      try {
        const authPdus = await this.getPdus((pdu.auth_events ?? []).map(eventIdOf));
        if (authPdus.size !== (pdu.auth_events ?? []).length) return reject("Missing auth events");
        const authState = authStateFromAuthEvents(pdu, [...authPdus.values()], version, createEvent);
        checkAuth(pdu, authState, version, { joinAuthorisedSignatureValid: opts.joinAuthorisedSignatureValid });
      } catch (err) {
        return reject(`Auth events: ${(err as Error).message}`);
      }
    }
    let before: StateBefore;
    if (opts.stateBefore) before = { ids: opts.stateBefore, snapshot: null };
    else before = await this.stateBefore(roomId, version, prevIds, createEvent);
    const beforeMap = await this.stateIdsToMap(before.ids);
    if (createEvent) beforeMap.set(stateKey(M.ROOM.CREATE, ""), createEvent);

    // With partial state (MSC3902) the state before the event lacks most memberships: fill the
    // gaps from the event's own auth events, and skip the soft-fail check against current state.
    // The event is re-checked once the full state is known.
    const partial = !opts.local && !opts.backfill && (await this.hs.partialState.isPartial(roomId));
    if (partial) {
      // As Synapse does: state-resolve the (partial) state before the event with the event's
      // claimed auth events, so that what we do know (bans, kicks) still applies.
      const authPdus = await this.getPdus((pdu.auth_events ?? []).map(eventIdOf));
      const claimed: StateIds = {};
      for (const a of authPdus.values()) if (a.state_key !== undefined) claimed[stateKey(a.type, a.state_key)] = a.event_id!;
      const resolved = await resolveState([before.ids, claimed], version, (ids) => this.getPdus(ids), createEvent);
      for (const [key, ev] of await this.stateIdsToMap(resolved)) beforeMap.set(key, ev);
    }
    if (!opts.local) {
      const reject = async (reason: string) => {
        await this.hs.db.upsert("outliers", {
          event_id: eventId,
          room_id: roomId,
          json: pdu,
          state_snapshot: null,
          rejected: reason,
          soft_failed: false,
        });
        this.caches.outliers.delete(eventId);
        return { eventId, status: "rejected" as const, reason };
      };
      // Auth against the state before the event.
      try {
        checkAuth(pdu, beforeMap, version, { joinAuthorisedSignatureValid: opts.joinAuthorisedSignatureValid });
      } catch (err) {
        // Rejections made against partial state (MSC3902) are revisited once the full state is known.
        return reject(`${partial ? PARTIAL_REJECTION : ""}State before: ${(err as Error).message}`);
      }
      // Soft failure: still part of the DAG, but not shown to clients.
      if (!opts.backfill && !opts.stateBefore && !partial) {
        const current = new Map(await this.currentState(roomId));
        if (createEvent) current.set(stateKey(M.ROOM.CREATE, ""), createEvent);
        const softFail = async () => {
          const ids = pdu.state_key !== undefined ? { ...before.ids, [stateKey(pdu.type, pdu.state_key)]: eventId } : before.ids;
          await this.hs.streams.write((snap) =>
            this.hs.transaction(async (db) => {
              await db.create("state_snapshots", { id: snap, room_id: roomId, prev: null, depth: 0, state: ids });
              await db.upsert("outliers", {
                event_id: eventId,
                room_id: roomId,
                json: pdu,
                state_snapshot: snap,
                rejected: null,
                soft_failed: true,
              });
            }),
          );
          this.caches.outliers.delete(eventId);
          return { eventId, status: "soft_failed" as const };
        };
        try {
          checkAuth(pdu, current, version, { joinAuthorisedSignatureValid: opts.joinAuthorisedSignatureValid });
        } catch {
          return softFail();
        }
        // Events the room's policy server does not recommend are soft-failed too.
        if (!(await this.hs.policyServers.recommended(roomId, version, pdu))) return softFail();
      }
    }
    // Local events need the policy server's signature before they are stored and sent.
    if (opts.local) await this.hs.policyServers.signLocal(roomId, version, pdu);
    return storeEvent(this.hs, this.caches, { roomId, version, pdu, before, beforeMap, features, opts });
  }

  /**
   * Finish a partial-state join (MSC3902): `fullBefore` is the complete state before our join
   * event. Recompute the state of the join and of every event received since, re-checking each
   * remote event against its now complete state (events wrongly accepted become rejected), then
   * rebuild the room's current state. Caller holds the room lock.
   */
  completePartialState(roomId: string, version: string, joinEventId: string, fullBefore: StateIds, notified: Set<string>) {
    return completePartialState(this.hs, this.caches, { roomId, version, joinEventId, fullBefore, notified });
  }

  async membership(roomId: string, userId: string) {
    return membershipOf(await this.currentState(roomId), userId);
  }

  async requireJoined(roomId: string, userId: string) {
    if (!(await this.exists(roomId))) throw errors.forbidden("You are not in this room");
    const state = await this.currentState(roomId);
    if (membershipOf(state, userId) !== "join") throw errors.forbidden("You are not joined to this room");
    return state;
  }

  async joinedMembers(roomId: string) {
    const rows = await this.hs.db.findMany("memberships", {
      where: [
        { field: "room_id", value: roomId },
        { field: "membership", value: "join" },
      ],
    });
    return rows.map((r) => r.user_id);
  }

  async roomsForUser(userId: string, membership = "join") {
    const rows = await this.hs.db.findMany("memberships", {
      where: [
        { field: "user_id", value: userId },
        { field: "membership", value: membership },
      ],
    });
    return rows.map((r) => r.room_id);
  }

  /**
   * Membership changes after `since` in the rooms where `userId` has a membership (in any state),
   * given the user's own membership rows if the caller has them.
   *
   * https://github.com/k18k/katrix/issues/31: /sync and device-list tracking
   * read every membership change on the server since their token and kept those in the user's
   * rooms; while many users joined, each sync parsed thousands of rows. This reads those rooms only.
   */
  async membershipChangesSince(userId: string, since: number, mine?: RowOf<"memberships">[]) {
    const own = mine ?? (await this.hs.db.findMany("memberships", { where: [{ field: "user_id", value: userId }] }));
    const rooms = [...new Set(own.map((m) => m.room_id))];
    if (rooms.length === 0) return [];
    return this.hs.db.findMany("memberships", {
      where: [
        { field: "room_id", operator: "in", value: rooms },
        { field: "stream", operator: "gt", value: since },
      ],
    });
  }

  /** All users sharing at least one joined room with `userId` (including themselves). */
  async usersSharingRooms(userId: string) {
    const cached = this.caches.sharing.get(userId);
    if (cached) return new Set(cached);
    const out = new Set<string>([userId]);
    for (const roomId of await this.roomsForUser(userId)) {
      for (const u of await this.joinedMembers(roomId)) out.add(u);
    }
    if (this.caches.sharing.size > 10000) this.caches.sharing.clear();
    this.caches.sharing.set(userId, out);
    return new Set(out);
  }

  /** Check whether a redaction would be permitted, before sending it. */
  async checkRedactionAllowed(roomId: string, sender: string, targetId: string) {
    const version = (await this.roomVersion(roomId))!;
    const state = await this.currentState(roomId);
    const pl = powerLevels(state, version);
    const target = await this.getEvent(targetId);
    if (target && target.pdu.room_id === roomId && target.pdu.sender !== sender && userLevel(pl, sender) < pl.redact) {
      throw errors.forbidden("Insufficient power level to redact this event");
    }
  }

  /**
   * Room state shared with invitees and knockers (MSC4311): full PDUs in federation
   * format, including the create event. Clients receive stripped versions.
   */
  strippedState(state: StateMap) {
    const types = [M.ROOM.CREATE, M.ROOM.JOIN_RULES, M.ROOM.NAME, M.ROOM.AVATAR, M.ROOM.CANONICAL_ALIAS, M.ROOM.ENCRYPTION, M.ROOM.TOPIC];
    const create = getState(state, M.ROOM.CREATE);
    const version = typeof create?.content?.room_version === "string" ? create.content.room_version : "1";
    return types.flatMap((t) => {
      const ev = getState(state, t);
      return ev ? [this.hs.federation.toFederationPdu(ev, version)] : [];
    });
  }

  /** The state snapshot visible to a user who is no longer joined (state at their leave). */
  async membershipEvent(roomId: string, userId: string) {
    const state = await this.currentState(roomId);
    const ev = getState(state, M.ROOM.MEMBER, userId);
    return ev?.event_id ? this.getEvent(ev.event_id) : null;
  }

  formatEvent(ev: StoredEvent, viewer?: { userId: string; deviceId: string } | null, opts: { includeRoomId?: boolean } = {}) {
    const client = toClientEvent(ev.pdu, opts);
    if (viewer && ev.txnToken && ev.txnToken === txnTokenOf(viewer.userId, viewer.deviceId)) {
      client.unsigned = { ...client.unsigned, transaction_id: ev.txnId };
    }
    if (ev.viewerMembership) client.unsigned = { ...client.unsigned, membership: ev.viewerMembership };
    return client;
  }

  stateToList(state: StateMap) {
    return [...state.values()];
  }

  // ---------------------------------------------------------------------------
  // Room lifecycle
  // ---------------------------------------------------------------------------

  // https://github.com/k18k/katrix/issues/146: room creation, membership changes and history visibility have modules of
  // their own (#131), and 0.4.1 removed the membership methods from here, which broke applications. These methods are how
  // code that uses the library has always reached them, and stay for it.

  /** Create a room for `sender` from a /createRoom request body; resolves to its `room_id` (and `room_alias`). */
  createRoom(sender: string, body: Record<string, unknown>) {
    return createRoom(this.hs, sender, body);
  }

  join(...args: Parameters<MembershipService["join"]>) {
    return this.hs.membership.join(...args);
  }

  invite(...args: Parameters<MembershipService["invite"]>) {
    return this.hs.membership.invite(...args);
  }

  setMembership(...args: Parameters<MembershipService["setMembership"]>) {
    return this.hs.membership.setMembership(...args);
  }

  resolveRoom(idOrAlias: string) {
    return this.hs.membership.resolveRoom(idOrAlias);
  }

  resolveRoomIdOrAlias(idOrAlias: string) {
    return this.hs.membership.resolveRoomIdOrAlias(idOrAlias);
  }

  removeGuests(roomId: string) {
    return this.hs.membership.removeGuests(roomId);
  }

  propagateProfile(userId: string) {
    return this.hs.membership.propagateProfile(userId);
  }

  /** Filter events down to those `userId` may see according to history visibility. */
  filterVisible(userId: string | null, roomId: string, events: StoredEvent[]) {
    return filterVisible(this.hs, userId, roomId, events);
  }

  /** Whether the user may view the room's current state / history at all (`world_readable` or member). */
  canPeek(roomId: string, userId: string) {
    return canPeek(this.hs, roomId, userId);
  }

  /** Record a room created on this server. */
  async register(room: { roomId: string; version: string; creator: string; isPublic: boolean }) {
    await this.hs.db.create("rooms", {
      room_id: room.roomId,
      room_version: room.version,
      creator: room.creator,
      is_public: room.isPublic,
      created_ts: Date.now(),
    });
    this.caches.versions.set(room.roomId, room.version);
  }

  /** Whether the room was created on this server and we still have its state. */
  async isLocallyHosted(roomId: string) {
    if (!(await this.exists(roomId))) return false;
    const create = await this.createEventOf(roomId);
    return !!create && this.hs.isLocalUser(create.sender);
  }

  /** Whether any local user is joined to the room (i.e. this server participates in it). */
  async serverIsJoined(roomId: string) {
    if (!(await this.exists(roomId))) return false;
    for (const [key, ev] of await this.currentState(roomId)) {
      const [type, userId] = splitStateKey(key);
      if (type === M.ROOM.MEMBER && ev.content?.membership === "join" && this.hs.isLocalUser(userId)) return true;
    }
    return false;
  }

  /**
   * Record a membership event for a room this server may not participate in (remote
   * invites, rejections, knocks) so that it shows up in /sync.
   */
  async recordRemoteMembership(pdu: PDU, version: string) {
    void version;
    const eventId = pdu.event_id!;
    const userId = pdu.state_key!;
    await this.hs.db.upsert("outliers", {
      event_id: eventId,
      room_id: pdu.room_id,
      json: pdu,
      state_snapshot: null,
      rejected: null,
      soft_failed: false,
    });
    this.caches.outliers.delete(eventId);
    if (!(await this.serverIsJoined(pdu.room_id))) {
      await this.hs.streams.write((stream) =>
        this.hs.db.upsert("memberships", {
          room_id: pdu.room_id,
          user_id: userId,
          membership: stringOrUndefined(pdu.content?.membership) ?? "leave",
          event_id: eventId,
          stream,
          forgotten: false,
        }),
      );
    }
    this.caches.sharing.clear();
    this.invalidate({ events: [eventId], sharing: true });
    this.hs.notifier.notify([userId]);
  }
}
