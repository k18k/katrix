import type { ClientEvent, ContentOf, Membership } from "@katrix/shared";
import type { ClientEvents } from "../client.ts";
import { MatrixEvent } from "../models/event.ts";
import { relationOf } from "../models/relations.ts";
import { Room } from "../models/room.ts";
import type { Store, Transaction } from "../storage/store.ts";
import type { TypedEmitter } from "../util/emitter.ts";
import type { JoinedRoomUpdate, SyncResult, TimelineUpdate } from "./types.ts";

// https://github.com/k18k/katrix/issues/131: this was part of MatrixClient (client.ts), beside the sync loop, the
// request methods and the encryption wiring. Bringing the rooms up to date from a sync result, and storing them, is one job.

export interface RoomEvent {
  event: MatrixEvent;
  room: Room;
}

/** What one sync round collects while its unit of work runs, for the client to act on once it has committed. */
export interface SyncRound {
  tx: Transaction;
  /** Events to emit after the commit. */
  emits: Array<() => void>;
  /** Encrypted events to decrypt after the commit. */
  toDecrypt: RoomEvent[];
  /** Users joined or invited to encrypted rooms: their devices are tracked. */
  encryptedJoins: Set<string>;
  /** The new events from others, to evaluate push rules on; absent in the first round. */
  notify?: RoomEvent[];
  /** The new live events, for the m.call.* among them once decrypted. */
  calls: RoomEvent[];
}

interface StoredRoom {
  membership: Membership;
  summary: Room["summary"];
  unread: Room["unreadNotifications"];
  backToken?: string;
  atStart?: boolean;
  inviteState: Room["inviteState"];
  accountData: Record<string, Record<string, unknown>>;
  membersLoaded: boolean;
}

export function isVerificationEvent(event: MatrixEvent) {
  return (
    event.type.startsWith("m.key.verification.") ||
    (event.type === "m.room.message" && (event.content as { msgtype?: unknown }).msgtype === "m.key.verification.request")
  );
}

export interface RoomSyncOptions {
  /** The client's rooms by ID: updated here, read by the client. */
  rooms: Map<string, Room>;
  userId: string;
  deviceId: string;
  maxTimelineEvents?: number;
  /** How many of a room's latest events are stored (default 50). */
  storedTimelineEvents?: number;
  emitter: Pick<TypedEmitter<ClientEvents>, "emit">;
  /** Our events being sent, by transaction ID: the copy that comes down /sync replaces its echo. */
  localEchoes: Map<string, RoomEvent>;
  /** This device's identity keys, when the client encrypts. */
  identityKeys: () => { curve25519: string; ed25519: string } | undefined;
  /** An unencrypted key verification event arrived in a room. */
  onVerificationEvent: (event: MatrixEvent) => void;
}

/** Keeps the client's rooms up to date from sync results, and stores and loads them. */
export class RoomSync {
  private readonly o: RoomSyncOptions;

  constructor(options: RoomSyncOptions) {
    this.o = options;
  }

  /** Apply the rooms of one sync result. */
  apply(round: SyncRound, rooms: SyncResult["rooms"]) {
    for (const [roomId, update] of Object.entries(rooms.join)) this.applyJoined(round, roomId, update);
    for (const [roomId, update] of Object.entries(rooms.invite)) this.applyInvite(round, roomId, "invite", update.strippedState);
    for (const [roomId, update] of Object.entries(rooms.knock)) this.applyInvite(round, roomId, "knock", update.strippedState);
    for (const [roomId, update] of Object.entries(rooms.leave)) {
      const room = this.roomFor(round, roomId, "leave");
      this.setMembership(round, room, "leave");
      this.applyStateAndTimeline(round, room, { ...update, replaceState: false });
      this.persist(round.tx, room);
    }
  }

  /** The rooms as they were stored, into the client's rooms. */
  async load(store: Store) {
    for (const [roomId, stored] of await store.list<StoredRoom>("rooms")) {
      const room = new Room(roomId, this.o.userId, stored.membership, { maxTimelineEvents: this.o.maxTimelineEvents });
      room.summary = stored.summary ?? {};
      room.unreadNotifications = stored.unread ?? room.unreadNotifications;
      room.inviteState = stored.inviteState ?? [];
      for (const [k, v] of Object.entries(stored.accountData ?? {})) room.accountData.set(k, v);
      for (const [, raw] of await store.list<ClientEvent>("room_state", `${roomId}|`)) room.state.setRaw(raw);
      room.state.membersLoaded = stored.membersLoaded ?? false;
      const timeline = await store.get<{ events: ClientEvent[]; complete: boolean }>("room_timeline", roomId);
      for (const event of room.timeline.append((timeline?.events ?? []).map((raw) => new MatrixEvent(raw)))) room.applyRelations(event);
      // The stored tail starts after the back token only if the whole segment was kept.
      room.timeline.backToken = timeline?.complete ? stored.backToken : undefined;
      room.timeline.atStart = timeline?.complete ? (stored.atStart ?? false) : false;
      this.o.rooms.set(roomId, room);
    }
  }

  persist(tx: Transaction, room: Room) {
    tx.put("rooms", room.roomId, {
      membership: room.membership,
      summary: room.summary,
      unread: room.unreadNotifications,
      backToken: room.timeline.backToken,
      atStart: room.timeline.atStart,
      inviteState: room.inviteState,
      accountData: Object.fromEntries(room.accountData),
      membersLoaded: room.state.membersLoaded,
    } satisfies StoredRoom);
    // The recent timeline as the server sent it: encrypted events stay encrypted at rest.
    const keep = this.o.storedTimelineEvents ?? 50;
    const recent = room.timeline.events.filter((e) => e.eventId && !e.localStatus?.match(/sending|encrypting|failed/)).slice(-keep);
    tx.put("room_timeline", room.roomId, { events: recent.map((e) => e.wire), complete: recent.length === room.timeline.events.length });
  }

  private roomFor(round: SyncRound, roomId: string, membership: Membership) {
    const known = this.o.rooms.get(roomId);
    if (known) return known;
    const room = new Room(roomId, this.o.userId, membership, { maxTimelineEvents: this.o.maxTimelineEvents });
    this.o.rooms.set(roomId, room);
    round.emits.push(() => this.o.emitter.emit("room", room));
    round.emits.push(() => this.o.emitter.emit("room.membership", room, membership, undefined));
    return room;
  }

  private setMembership(round: SyncRound, room: Room, membership: Membership) {
    const previous = room.membership;
    if (previous === membership) return;
    room.membership = membership;
    round.emits.push(() => this.o.emitter.emit("room.membership", room, membership, previous));
  }

  private applyInvite(round: SyncRound, roomId: string, membership: "invite" | "knock", stripped: Room["inviteState"]) {
    const room = this.roomFor(round, roomId, membership);
    this.setMembership(round, room, membership);
    room.inviteState = stripped.filter((e) => typeof e?.type === "string");
    this.persist(round.tx, room);
  }

  private applyJoined(round: SyncRound, roomId: string, update: JoinedRoomUpdate) {
    const room = this.roomFor(round, roomId, "join");
    this.setMembership(round, room, "join");
    room.inviteState = [];
    if (update.summary) {
      room.summary = {
        heroes: update.summary.heroes?.length ? update.summary.heroes : room.summary.heroes,
        joinedMemberCount: update.summary.joinedMemberCount ?? room.summary.joinedMemberCount,
        invitedMemberCount: update.summary.invitedMemberCount ?? room.summary.invitedMemberCount,
      };
    }
    if (update.unreadNotifications) {
      room.unreadNotifications = {
        highlight: update.unreadNotifications.highlight_count ?? room.unreadNotifications.highlight,
        notification: update.unreadNotifications.notification_count ?? room.unreadNotifications.notification,
      };
    }
    this.applyStateAndTimeline(round, room, { ...update, replaceState: update.initial === true });
    if (update.unreadThreadNotifications) {
      room.threadNotifications.clear();
      for (const [threadId, c] of Object.entries(update.unreadThreadNotifications))
        room.threadNotifications.set(threadId, { highlight: c?.highlight_count ?? 0, notification: c?.notification_count ?? 0 });
    }
    for (const ev of update.ephemeral) this.applyEphemeral(round, room, ev);
    for (const ev of update.accountData) {
      if (typeof ev.type !== "string") continue;
      room.accountData.set(ev.type, ev.content as Record<string, unknown>);
      round.emits.push(() => this.o.emitter.emit("room.accountData", room, ev));
    }
    this.persist(round.tx, room);
  }

  private applyStateAndTimeline(
    round: SyncRound,
    room: Room,
    update: { state: ClientEvent[]; timeline: TimelineUpdate; replaceState: boolean; stateAfter?: boolean },
  ) {
    const { state, timeline, stateAfter = false } = update;
    if (update.replaceState && state.length > 0 && room.state.all().length > 0) {
      for (const old of room.state.all()) round.tx.delete("room_state", `${room.roomId}|${old.wire.type}|${old.stateKey}`);
      room.state.clear();
    }
    // `state` comes before the timeline, or (state_after) after it, where it has the last word.
    if (!stateAfter) for (const raw of state) this.applyState(round, room, { ...raw, room_id: room.roomId });
    if (timeline.limited) room.timeline.reset(timeline.prevBatch);
    else if (room.timeline.events.length === 0 && room.timeline.backToken === undefined) room.timeline.backToken = timeline.prevBatch;

    const fresh: MatrixEvent[] = [];
    for (const raw of timeline.events) {
      const wire = { ...raw, room_id: room.roomId } as ClientEvent;
      if (this.replaceEcho(round, room, wire)) continue;
      const known = wire.event_id ? room.timeline.find(wire.event_id) : undefined;
      if (known) {
        // Seen in a round whose unit of work did not commit: it was never decrypted.
        if (known.isEncrypted() && known.decryptionStatus === "pending") round.toDecrypt.push({ event: known, room });
        continue;
      }
      const event = new MatrixEvent(wire);
      if (wire.state_key !== undefined) this.applyState(round, room, wire);
      if (wire.type === "m.room.redaction") this.applyRedaction(round, room, wire);
      fresh.push(event);
    }
    for (const event of room.timeline.append(fresh)) this.addLive(round, room, event);
    if (stateAfter) for (const raw of state) this.applyState(round, room, { ...raw, room_id: room.roomId });
  }

  /** Our own event coming back: it replaces its local echo instead of appearing twice. Whether `wire` was one. */
  private replaceEcho(round: SyncRound, room: Room, wire: ClientEvent) {
    const txnId = wire.unsigned?.transaction_id;
    if (typeof txnId !== "string" || wire.sender !== this.o.userId) return false;
    const echo = this.o.localEchoes.get(txnId);
    if (!echo || echo.room !== room) return false;
    const clear = { type: echo.event.type as string, content: echo.event.content as Record<string, unknown> };
    const wasClear = !echo.event.isEncrypted();
    echo.event.wire = wire;
    // We know what we encrypted: the echo keeps showing it.
    const keys = this.o.identityKeys();
    if (wasClear && wire.type === "m.room.encrypted" && keys) {
      echo.event.setDecrypted(clear, {
        senderCurve25519Key: keys.curve25519,
        claimedEd25519Key: keys.ed25519,
        senderDeviceId: this.o.deviceId,
        authenticity: "authenticated",
      });
    }
    echo.event.localStatus = "sent";
    room.timeline.index(echo.event);
    this.o.localEchoes.delete(txnId);
    if (wire.state_key !== undefined) this.applyState(round, room, wire);
    return true;
  }

  /** A new event at the live end of a room's timeline. */
  private addLive(round: SyncRound, room: Room, event: MatrixEvent) {
    this.indexRelations(round, room, event);
    if (event.isEncrypted()) round.toDecrypt.push({ event, room });
    if (round.notify && room.membership === "join" && event.sender !== this.o.userId) round.notify.push({ event, room });
    if (room.membership === "join") round.calls.push({ event, room });
    if (!event.isEncrypted() && isVerificationEvent(event)) round.emits.push(() => this.o.onVerificationEvent(event));
    round.emits.push(() => this.o.emitter.emit("room.timeline", event, room, { live: true }));
  }

  applyState(round: Pick<SyncRound, "tx" | "emits" | "encryptedJoins">, room: Room, raw: ClientEvent) {
    if (typeof raw.type !== "string" || typeof raw.state_key !== "string") return;
    const event = new MatrixEvent(raw);
    const previous = room.state.set(event);
    round.tx.put("room_state", `${room.roomId}|${raw.type}|${raw.state_key}`, raw);
    if (raw.type === "m.room.member" && room.isEncrypted()) {
      const m = (raw.content as ContentOf<"m.room.member">).membership;
      if (m === "join" || m === "invite") round.encryptedJoins.add(raw.state_key);
    }
    // A room that turns encrypted: everyone in it is now someone we encrypt for.
    if (raw.type === "m.room.encryption")
      for (const m of room.state.members()) if (m.membership === "join" || m.membership === "invite") round.encryptedJoins.add(m.userId);
    round.emits.push(() => this.o.emitter.emit("room.state", event, room, previous));
  }

  private applyRedaction(round: SyncRound, room: Room, redaction: ClientEvent) {
    const target = redaction.redacts ?? (redaction.content as { redacts?: string }).redacts;
    if (typeof target !== "string") return;
    const event = room.timeline.find(target);
    if (!event) return;
    event.applyRedaction(redaction);
    const related = room.removeRelations(event);
    round.emits.push(() => this.o.emitter.emit("room.redaction", event, room, redaction));
    if (related) round.emits.push(() => this.o.emitter.emit("room.relation", related, event, room));
  }

  /** Index an event's relation; a server-bundled edit of it is decrypted along with it. */
  indexRelations(round: Pick<SyncRound, "emits" | "toDecrypt">, room: Room, event: MatrixEvent) {
    const target = room.applyRelations(event);
    const bundled = room.bundledReplacement(event);
    if (bundled?.isEncrypted() && bundled.decryptionStatus === "pending") round.toDecrypt.push({ event: bundled, room });
    if (relationOf(event)) round.emits.push(() => this.o.emitter.emit("room.relation", target, event, room));
  }

  private applyEphemeral(round: SyncRound, room: Room, ev: ClientEvent) {
    if (ev.type === "m.typing") {
      const ids = (ev.content as { user_ids?: unknown }).user_ids;
      room.typing = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
      round.emits.push(() => this.o.emitter.emit("room.typing", room, room.typing));
    } else if (ev.type === "m.receipt") {
      for (const [eventId, byType] of Object.entries(
        ev.content as Record<string, Record<string, Record<string, { ts?: number; thread_id?: string }>>>,
      )) {
        for (const [type, byUser] of Object.entries(byType ?? {})) {
          let m = room.receipts.get(type);
          if (!m) room.receipts.set(type, (m = new Map()));
          for (const [userId, r] of Object.entries(byUser ?? {})) m.set(userId, { eventId, ts: r?.ts, threadId: r?.thread_id });
        }
      }
      round.emits.push(() => this.o.emitter.emit("room.receipt", room, ev));
    }
  }
}
