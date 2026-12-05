import { isObject, M, stringOrUndefined } from "@katrix/shared";
import { powerLevels, userLevel, type StateMap } from "#core/authrules.ts";
import { eventIdOf, redactPdu, splitStateKey, stateKey, toClientEvent, type PDU, type roomVersionFeatures } from "#core/events.ts";
import type { RoomCaches } from "#core/rooms.cache.ts";
import { txnTokenOf, type PersistOptions, type PersistResult, type StateBefore, type StoredEvent } from "#core/rooms.ts";
import { resolveState, type StateIds } from "#core/stateres.ts";
import type { Homeserver } from "#homeserver.ts";
import type { NewRow } from "#storage/database.ts";

// https://github.com/k18k/katrix/issues/131: storing an event was a 260-line private method of the room service. It is
// the write path on its own here: the room service checks an event (`persistEvent`) and hands it over.

/** A full state snapshot is written after this many deltas. */
const SNAPSHOT_INTERVAL = 64;

/**
 * Store an event that passed its checks: its state snapshot, the room's forward extremities and current state, and what
 * follows from them (caches, push, federation, waking /sync). The caller holds the room lock.
 * @internal
 */
export async function storeEvent(
  hs: Homeserver,
  caches: RoomCaches,
  event: {
    roomId: string;
    version: string;
    pdu: PDU;
    before: StateBefore;
    beforeMap: StateMap;
    features: ReturnType<typeof roomVersionFeatures>;
    opts: PersistOptions;
  },
): Promise<PersistResult> {
  const { roomId, version, pdu, before, beforeMap, features, opts } = event;
  const eventId = pdu.event_id!;
  const sender = pdu.sender;
  const backfill = !!opts.backfill;
  // The stream position is "in flight" until the event is committed, so no reader can skip past it.
  const lease = opts.stream !== undefined || backfill ? null : await hs.streams.allocate();
  const stream = opts.stream ?? (backfill ? await hs.streams.backfillId() : lease!.id);
  let wake: (() => Promise<void>) | null = null;
  try {
    const isState = pdu.state_key !== undefined;
    const key = isState ? stateKey(pdu.type, pdu.state_key!) : null;
    const prevState = key ? beforeMap.get(key) : undefined;
    const afterIds: StateIds = key ? { ...before.ids, [key]: eventId } : before.ids;

    // State snapshot: reuse the predecessor's for non-state events; otherwise store a delta or a full snapshot.
    let snapshot: number;
    let snapshotRow: (NewRow<"state_snapshots"> & { depth: number }) | null = null;
    if (!isState && before.snapshot !== null && before.snapshot !== 0) {
      snapshot = before.snapshot;
    } else {
      snapshot = stream;
      const depth = before.snapshot ? (await snapshotDepth(hs, caches, before.snapshot)) + 1 : 0;
      snapshotRow =
        before.snapshot && key && depth < SNAPSHOT_INTERVAL
          ? { id: snapshot, room_id: roomId, prev: before.snapshot, depth, state: { [key]: eventId } }
          : { id: snapshot, room_id: roomId, prev: null, depth: 0, state: afterIds };
    }

    const unsigned: Record<string, unknown> = { ...pdu.unsigned };
    if (prevState) {
      unsigned.prev_content = prevState.content;
      unsigned.prev_sender = prevState.sender;
      unsigned.replaces_state = prevState.event_id;
    }
    if (pdu.type === M.ROOM.MEMBER && (pdu.content.membership === "invite" || pdu.content.membership === "knock") && opts.local) {
      unsigned[pdu.content.membership === "invite" ? "invite_room_state" : "knock_room_state"] = hs.rooms.strippedState(beforeMap);
    }
    const stored: PDU = Object.keys(unsigned).length ? { ...pdu, unsigned } : pdu;
    const view: PDU = stored.room_id ? stored : { ...stored, room_id: roomId };
    const txnToken = opts.txnId && opts.deviceId ? txnTokenOf(sender, opts.deviceId) : null;
    const relation = pdu.content?.[M.RELATES_TO];
    const redactsId = features.v11 ? pdu.content?.redacts : pdu.redacts;
    const redaction =
      pdu.type === M.ROOM.REDACTION && typeof redactsId === "string" ? await prepareRedaction(hs, redactsId, view, version) : null;

    // Forward extremities and the resulting current state.
    let newExtremities: string[] | null = null;
    let stateChanges: { key: string; eventId: string | null }[] = [];
    let newCurrentIds: StateIds | null = null;
    if (!backfill) {
      const prevIds = new Set((pdu.prev_events ?? []).map(eventIdOf));
      const old = await hs.rooms.extremities(roomId);
      newExtremities = [...old.filter((id) => !prevIds.has(id)), eventId];
      const oldCurrent = await hs.rooms.currentStateIds(roomId);
      if (newExtremities.length === 1) {
        newCurrentIds = afterIds;
      } else {
        const sets: StateIds[] = [afterIds];
        for (const ext of newExtremities) {
          if (ext === eventId) continue;
          const snap = await hs.rooms.snapshotOf(ext);
          if (snap !== null) sets.push(await hs.rooms.snapshotIds(snap));
        }
        const createEvent = features.v12
          ? (beforeMap.get(stateKey(M.ROOM.CREATE, "")) ?? (pdu.type === M.ROOM.CREATE ? pdu : undefined))
          : undefined;
        newCurrentIds = await resolveState(
          sets,
          version,
          async (ids) => {
            const found = await hs.rooms.getPdus(ids);
            if (ids.includes(eventId)) found.set(eventId, view);
            return found;
          },
          createEvent,
        );
      }
      for (const k of new Set([...Object.keys(oldCurrent), ...Object.keys(newCurrentIds)])) {
        if (oldCurrent[k] !== newCurrentIds[k]) stateChanges.push({ key: k, eventId: newCurrentIds[k] ?? null });
      }
    }
    const changedPdus = await hs.rooms.getPdus(stateChanges.map((c) => c.eventId).filter((x): x is string => !!x && x !== eventId));
    changedPdus.set(eventId, view);

    await hs.transaction(async (db) => {
      if (snapshotRow) await db.create("state_snapshots", snapshotRow);
      await db.create("events", {
        event_id: eventId,
        room_id: roomId,
        stream,
        depth: pdu.depth,
        type: pdu.type,
        state_key: pdu.state_key ?? null,
        sender,
        json: stored,
        state_snapshot: snapshot,
        txn_id: txnToken ? opts.txnId : null,
        txn_token: txnToken,
        redacted_by: null,
        gap: !!opts.gap,
      });
      // An outlier that is now part of the timeline.
      await db.delete("outliers", [{ field: "event_id", value: eventId }]);
      const edge = pdu.content?.[M.RELATIONSHIP];
      if (isObject(edge) && typeof edge.event_id === "string" && typeof edge.rel_type === "string") {
        await db.upsert("event_edges", {
          event_id: eventId,
          room_id: roomId,
          parent_id: edge.event_id,
          rel_type: edge.rel_type,
          ts: pdu.origin_server_ts ?? 0,
          depth: pdu.depth ?? 0,
        });
      }
      if (isObject(relation) && typeof relation.event_id === "string" && typeof relation.rel_type === "string") {
        await db.upsert("relations", {
          event_id: eventId,
          room_id: roomId,
          parent_id: relation.event_id,
          rel_type: relation.rel_type,
          type: pdu.type,
          sender,
          stream,
        });
      }
      if (newExtremities) {
        for (const prev of (pdu.prev_events ?? []).map(eventIdOf)) {
          await db.delete("forward_extremities", [
            { field: "room_id", value: roomId },
            { field: "event_id", value: prev },
          ]);
        }
        await db.upsert("forward_extremities", { room_id: roomId, event_id: eventId });
      }
      for (const change of stateChanges) {
        const [type, sk] = splitStateKey(change.key);
        const where = [
          { field: "room_id", value: roomId },
          { field: "type", value: type },
          { field: "state_key", value: sk },
        ];
        if (change.eventId === null) {
          await db.delete("current_state", where);
          if (type === M.ROOM.MEMBER)
            await db.delete("memberships", [
              { field: "room_id", value: roomId },
              { field: "user_id", value: sk },
            ]);
          continue;
        }
        await db.upsert("current_state", { room_id: roomId, type, state_key: sk, event_id: change.eventId });
        if (type === M.ROOM.MEMBER) {
          const member = changedPdus.get(change.eventId);
          await db.upsert("memberships", {
            room_id: roomId,
            user_id: sk,
            membership: stringOrUndefined(member?.content?.membership) ?? "leave",
            event_id: change.eventId,
            stream,
            forgotten: false,
          });
        }
      }
      if (redaction) {
        await db.update("events", [{ field: "event_id", value: redaction.targetId }], { json: redaction.redacted, redacted_by: eventId });
        await db.delete("relations", [{ field: "event_id", value: redaction.targetId }]);
      }
    });

    // Committed: update caches.
    caches.outliers.delete(eventId);
    if (snapshotRow) {
      caches.snapshots.set(snapshot, afterIds);
      caches.snapshotDepths.set(snapshot, snapshotRow.depth);
    }
    caches.events.set(eventId, { pdu: view, stream, snapshot, txnId: txnToken ? opts.txnId! : null, txnToken, gap: !!opts.gap });
    if (newExtremities) caches.extremities.set(roomId, newExtremities);
    let newState = await hs.rooms.currentState(roomId);
    if (stateChanges.length) {
      newState = new Map(newState);
      for (const c of stateChanges) {
        if (c.eventId === null) newState.delete(c.key);
        else newState.set(c.key, changedPdus.get(c.eventId)!);
      }
      caches.state.set(roomId, newState);
    }
    if (redaction) commitRedaction(caches, redaction, roomId);
    hs.rooms.invalidate({
      rooms: newExtremities ? [roomId] : [],
      events: [eventId, ...(redaction ? [redaction.targetId] : [])],
      sharing: stateChanges.some((c) => c.key.startsWith("m.room.member\u0000")),
    });

    const memberChanges = stateChanges.filter((c) => c.key.startsWith("m.room.member\u0000"));
    if (memberChanges.length) {
      caches.forgetSharing(
        newState,
        memberChanges.map((c) => splitStateKey(c.key)[1]),
      );
      for (const c of memberChanges) {
        const userId = splitStateKey(c.key)[1];
        if (hs.isLocalUser(userId) || c.eventId === eventId) await hs.keys.markDeviceListChanged(userId, false);
        // A remote user's cached device list is only trusted while continuously tracked.
        if (!hs.isLocalUser(userId)) {
          const m = changedPdus.get(c.eventId ?? "")?.content?.membership;
          if (m === "join" && prevState?.content?.membership !== "join" && c.eventId === eventId) await hs.keys.dropRemoteCache(userId);
          else if (m !== "join" && !(await hs.keys.isTracked(userId))) await hs.keys.dropRemoteCache(userId);
        }
        // A local user joining a room shares their devices with the servers in it.
        const joinedNow = changedPdus.get(c.eventId ?? "")?.content?.membership === "join";
        const wasJoined = c.eventId === eventId && prevState?.content?.membership === "join";
        if (hs.isLocalUser(userId) && joinedNow && !wasJoined) {
          // Only the servers of this room, as far as its (possibly partial) state tells.
          const to = hs.federation.serversInRoom(newState);
          if (to.size)
            void hs.federation
              .onDeviceListChange(userId, undefined, to)
              .catch((err) => hs.logger.warn("Device list update to federation failed", err));
        }
      }
    }

    // PoC: each local member's copy of the room's state follows (core/inbox.ts).
    if (!backfill && hs.config.inbox && stateChanges.length) await hs.inbox.stateChanged(roomId, stateChanges, newState, stream);
    if (!backfill) {
      const storedEvent = caches.events.get(eventId)!;
      try {
        await hs.push.onEvent(storedEvent, newState, version);
      } catch (err) {
        hs.logger.error("Push processing failed for", eventId, err);
      }
      if (opts.local && !opts.noFederate) hs.federation.onLocalEvent(view, newState);
      if (hs.appservices.registrations.length)
        await hs.appservices.onEvent(view, newState).catch((err) => hs.logger.warn("Appservice push failed", err));
      if (isState)
        await hs.delayedEvents
          .onStateEvent(roomId, pdu.type, pdu.state_key!, sender)
          .catch((err) => hs.logger.warn("Delayed events state update failed", err));
      // Guests leave rooms that stop allowing them (#87). In the background: it sends events, under the room lock.
      if (key === stateKey(M.ROOM.GUEST_ACCESS, "") && pdu.content?.guest_access !== "can_join")
        void hs.membership.removeGuests(roomId).catch((err) => hs.logger.warn("Could not remove guests from", roomId, err));
      wake = async () => {
        hs.notifier.notify(await interestedUsers(hs, roomId), backfill ? undefined : stream);
        hs.emit("event", toClientEvent(view));
        // Admin room commands run in the background so the sender's request is not delayed.
        if (hs.adminRoom) void hs.adminRoom.onEvent(view).catch((err) => hs.logger.error("Admin command failed", err));
      };
    }
  } finally {
    await lease?.done();
  }
  await wake?.();
  return { eventId, status: "persisted" };
}

async function snapshotDepth(hs: Homeserver, caches: RoomCaches, id: number) {
  const cached = caches.snapshotDepths.get(id);
  if (cached !== undefined) return cached;
  const row = await hs.db.findOne("state_snapshots", [{ field: "id", value: id }]);
  const depth = row?.depth ?? 0;
  caches.snapshotDepths.set(id, depth);
  return depth;
}

/** Users that should be woken up for events in this room. */
export async function interestedUsers(hs: Homeserver, roomId: string) {
  const rows = await hs.db.findMany("memberships", { where: [{ field: "room_id", value: roomId }] });
  return rows.map((r) => r.user_id);
}

async function prepareRedaction(hs: Homeserver, targetId: string, redaction: PDU, version: string) {
  const target = await hs.rooms.getEvent(targetId);
  if (!target || target.pdu.room_id !== redaction.room_id) return null;
  const state = await hs.rooms.currentState(redaction.room_id);
  const pl = powerLevels(state, version);
  // Senders may always redact their own events; otherwise the redact level is needed.
  if (target.pdu.sender !== redaction.sender && userLevel(pl, redaction.sender) < pl.redact) return null;
  const redacted = redactPdu(target.pdu, version);
  redacted.unsigned = { redacted_because: toClientEvent(redaction) };
  if (target.pdu.unsigned?.prev_content) redacted.unsigned.prev_content = target.pdu.unsigned.prev_content;
  return { targetId, target, redacted };
}

function commitRedaction(caches: RoomCaches, r: { targetId: string; target: StoredEvent; redacted: PDU }, roomId: string) {
  const view = r.redacted.room_id ? r.redacted : { ...r.redacted, room_id: roomId };
  caches.events.set(r.targetId, { ...r.target, pdu: view });
  if (r.target.pdu.state_key !== undefined) {
    const key = stateKey(r.target.pdu.type, r.target.pdu.state_key);
    const cur = caches.state.get(roomId);
    // A new map, not a change of the cached one: readers key what they derive from a state map on the map (api/sync.ts).
    if (cur?.get(key)?.event_id === r.targetId) caches.state.set(roomId, new Map(cur).set(key, view));
  }
}
