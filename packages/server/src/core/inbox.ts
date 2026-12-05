import { M, stringOrUndefined } from "@katrix/shared";
import type { StateMap } from "#core/authrules.ts";
import { splitStateKey } from "#core/events.ts";
import type { StoredEvent } from "#core/rooms.ts";
import type { Homeserver } from "#homeserver.ts";
import { upsertMany } from "#storage/batch.ts";
import type { NewRow } from "#storage/database.ts";

// PROOF OF CONCEPT. Every user has an inbox: when something happens in a room, a row goes to the inbox of each local
// member (`user_inbox_events`), and the room's state is kept per member (`user_inbox_states`). /sync then reads the user's
// rows after their token and returns them: the work is done once, by the write, not by every reader.

export interface Recipient {
  userId: string;
  notify: boolean;
  highlight: boolean;
}

type Counts = { notification_count: number; highlight_count: number };

export class InboxService {
  private readonly hs: Homeserver;
  /** Unread counts by `user|room`, kept in step with the rows written (a restart starts them from 0: PoC). */
  private readonly unread = new Map<string, Counts>();

  constructor(hs: Homeserver) {
    this.hs = hs;
  }

  /** Put an event into the inbox of each recipient, with their unread counts after it. */
  async deliver(ev: StoredEvent, recipients: Recipient[]) {
    if (recipients.length === 0) return;
    const roomId = ev.pdu.room_id;
    const rows = recipients.map((r) => {
      const counts = this.count(r, roomId);
      return {
        user_id: r.userId,
        stream: ev.stream,
        room_id: roomId,
        event_id: ev.pdu.event_id!,
        notify: r.notify,
        highlight: r.highlight,
        unread: counts.notification_count,
        unread_highlight: counts.highlight_count,
      } satisfies NewRow<"user_inbox_events">;
    });
    await this.hs.transaction((db) => upsertMany(db, "user_inbox_events", rows));
  }

  private count(r: Recipient, roomId: string) {
    const key = `${r.userId}|${roomId}`;
    const before = this.unread.get(key) ?? { notification_count: 0, highlight_count: 0 };
    if (!r.notify) return before;
    const after = { notification_count: before.notification_count + 1, highlight_count: before.highlight_count + (r.highlight ? 1 : 0) };
    this.unread.set(key, after);
    return after;
  }

  unreadCounts(userId: string, roomId: string): Counts {
    return this.unread.get(`${userId}|${roomId}`) ?? { notification_count: 0, highlight_count: 0 };
  }

  markRead(userId: string, roomId: string) {
    this.unread.delete(`${userId}|${roomId}`);
  }

  /**
   * A room's state changed: each local member's copy of it follows, and a local user who joined gets the whole state.
   */
  async stateChanged(roomId: string, changes: { key: string; eventId: string | null }[], state: StateMap, stream: number) {
    const members: string[] = [];
    for (const [key, ev] of state) {
      const [type, userId] = splitStateKey(key);
      if (type === M.ROOM.MEMBER && ev.content?.membership === "join" && this.hs.isLocalUser(userId)) members.push(userId);
    }
    const rows = new Map<string, NewRow<"user_inbox_states">>();
    const put = (userId: string, key: string, eventId: string) => {
      const [type, stateKey] = splitStateKey(key);
      rows.set(`${userId}|${key}`, { user_id: userId, room_id: roomId, type, state_key: stateKey, event_id: eventId, stream });
    };
    for (const change of changes) {
      if (change.eventId === null) continue;
      for (const userId of members) put(userId, change.key, change.eventId);
      const [type, target] = splitStateKey(change.key);
      const joined = type === M.ROOM.MEMBER && stringOrUndefined(state.get(change.key)?.content?.membership) === "join";
      if (joined && this.hs.isLocalUser(target)) for (const [key, ev] of state) put(target, key, ev.event_id!);
    }
    if (rows.size) await this.hs.transaction((db) => upsertMany(db, "user_inbox_states", [...rows.values()]));
  }

  /** The user's inbox after `since` and up to `to`, oldest first, by room. */
  async since(userId: string, since: number, to: number) {
    const rows = await this.hs.db.findMany("user_inbox_events", {
      where: [
        { field: "user_id", value: userId },
        { field: "stream", operator: "gt", value: since },
        { field: "stream", operator: "lte", value: to },
      ],
      sortBy: { field: "stream", direction: "asc" },
    });
    return Map.groupBy(rows, (r) => r.room_id);
  }

  /** The newest rows of the user's inbox up to `to`, oldest first, by room (for a first sync). */
  async latest(userId: string, to: number, limit: number) {
    const rows = await this.hs.db.findMany("user_inbox_events", {
      where: [
        { field: "user_id", value: userId },
        { field: "stream", operator: "lte", value: to },
      ],
      sortBy: { field: "stream", direction: "desc" },
      limit,
    });
    return Map.groupBy(rows.reverse(), (r) => r.room_id);
  }

  /** The user's copy of the state of their rooms, by room. */
  async states(userId: string) {
    const rows = await this.hs.db.findMany("user_inbox_states", { where: [{ field: "user_id", value: userId }] });
    return Map.groupBy(rows, (r) => r.room_id);
  }
}
