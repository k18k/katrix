import type { Recipient } from "#core/inbox.ts";
import { evaluatePushRules as evaluateRules, isObject, M, pushTweaks as tweaksOf, stringOrUndefined } from "@katrix/shared";
import { getState, powerLevels, userLevel, type StateMap } from "#core/authrules.ts";
import { splitStateKey, toClientEvent, type PDU } from "#core/events.ts";
import { readOnlyRules } from "#core/pushrules.ts";
import { isSubscribed } from "#api/threadsubs.ts";
import type { StoredEvent } from "#core/rooms.ts";
import type { Homeserver } from "#homeserver.ts";
import type { WhereClause } from "#storage/types.ts";
import type { NewRow, RowOf } from "#storage/database.ts";
import { upsertMany } from "#storage/batch.ts";
import { freeze } from "#core/changes.ts";

/** Thread an event belongs to for notification purposes ("main" for the main timeline). */
export function threadIdOf(event: PDU) {
  const rel = event.content?.[M.RELATES_TO];
  return isObject(rel) && rel.rel_type === M.THREAD && typeof rel.event_id === "string" ? rel.event_id : "main";
}

/**
 * Push rule evaluation and push gateway delivery. Every new event is evaluated for
 * every local member; matches are stored for unread counts and `/notifications`.
 */
type Counts = { notification_count: number; highlight_count: number };
export interface UnreadCounts {
  readonly room: Readonly<Counts>;
  readonly threads: Readonly<Record<string, Readonly<Counts>>>;
}

export class PushService {
  private hs: Homeserver;

  constructor(hs: Homeserver) {
    this.hs = hs;
  }

  async onEvent(ev: StoredEvent, state: StateMap, version: string) {
    const event = ev.pdu;
    const members: string[] = [];
    for (const [key, member] of state) {
      const [type, userId] = splitStateKey(key);
      if (type !== M.ROOM.MEMBER) continue;
      const m = member.content?.membership;
      // Invitees are evaluated for their own invite event.
      if (m === "join" || (m === "invite" && event.type === M.ROOM.MEMBER && event.state_key === userId)) members.push(userId);
    }
    const joined = members.filter((u) => getState(state, M.ROOM.MEMBER, u)?.content?.membership === "join");
    const pl = powerLevels(state, version);
    const senderLevel = userLevel(pl, event.sender);
    const thread = threadIdOf(event);
    const notified: { userId: string; row: NewRow<"notifications">; tweaks: ReturnType<typeof tweaksOf> }[] = [];
    // PoC: who gets the event in their inbox: the local members, and the local user a membership event is about.
    const inbox = this.hs.config.inbox;
    const recipients = new Map<string, Recipient>();
    if (inbox) {
      for (const u of joined) if (this.hs.isLocalUser(u)) recipients.set(u, { userId: u, notify: false, highlight: false });
      const about = event.type === M.ROOM.MEMBER ? event.state_key : undefined;
      if (about && this.hs.isLocalUser(about)) recipients.set(about, { userId: about, notify: false, highlight: false });
    }
    for (const userId of members) {
      if (userId === event.sender || !this.hs.isLocalUser(userId)) continue;
      const rules = await readOnlyRules(this.hs, userId);
      const actions = evaluateRules(rules, {
        event,
        userId,
        displayName: stringOrUndefined(getState(state, M.ROOM.MEMBER, userId)?.content?.displayname) ?? null,
        memberCount: joined.length,
        senderLevel: Number.isFinite(senderLevel) ? senderLevel : Number.MAX_SAFE_INTEGER,
        notificationLevels: pl.notifications,
        threadSubscribed: thread === "main" ? undefined : await isSubscribed(this.hs, userId, event.room_id, thread),
      });
      if (!actions || !actions.includes("notify")) continue;
      const tweaks = tweaksOf(actions);
      if (inbox) recipients.set(userId, { userId, notify: true, highlight: tweaks.highlight === true });
      notified.push({
        userId,
        tweaks,
        row: {
          user_id: userId,
          room_id: event.room_id,
          event_id: event.event_id!,
          stream: ev.stream,
          highlight: tweaks.highlight === true,
          thread_id: thread,
          actions,
          ts: Date.now(),
        },
      });
    }
    // PoC: the inbox rows carry what the notification rows did (who is notified, the unread counts).
    if (inbox) await this.hs.inbox.deliver(ev, [...recipients.values()]);
    if (notified.length === 0) return;
    // https://github.com/k18k/katrix/issues/27: each row was its own write, so a
    // message cost one commit per notified member (on SQLite, an fsync each on the main thread).
    // The rows of one event are written in one transaction, then pushed.
    // https://github.com/k18k/katrix/issues/39: and with multi-row statements,
    // not one per member, which made them the most frequent statement under load.
    if (!inbox)
      await this.hs.transaction((db) =>
        upsertMany(
          db,
          "notifications",
          notified.map((n) => n.row),
        ),
      );
    // https://github.com/k18k/katrix/issues/31: one query for the pushers of
    // everyone notified, instead of one per member.
    const pushers = await this.hs.db.findMany("pushers", {
      where: [{ field: "user_id", operator: "in", value: notified.map((n) => n.userId) }],
    });
    // https://github.com/k18k/katrix/issues/108: the pusher list was filtered again for every
    // notified user (users × pushers); it is grouped by user once.
    const pushersByUser = Map.groupBy(pushers, (p) => p.user_id);
    for (const n of notified) {
      const own = pushersByUser.get(n.userId);
      if (own) void this.deliver(n.userId, ev, state, n.tweaks, own).catch((err) => this.hs.logger.warn("Push delivery failed", err));
    }
  }

  /** Unread notification counts since the user's read receipts. */
  /** Stream positions up to which the user has read the room (unthreaded) and each thread. */
  private async readPositions(userId: string, roomId: string) {
    const receipts = await this.hs.db.findMany("receipts", {
      where: [
        { field: "room_id", value: roomId },
        { field: "user_id", value: userId },
      ],
    });
    let unthreaded = 0;
    const threadRead = new Map<string, number>();
    const readReceipts = receipts.filter((r) => r.receipt_type === M.READ._ || r.receipt_type === M.READ.PRIVATE);
    // https://github.com/k18k/katrix/issues/108: each receipt's event was read on its own, one
    // query per receipt on every unread count; they are read in one batch.
    const targets = await this.hs.rooms.getEvents(readReceipts.map((r) => r.event_id));
    for (const r of readReceipts) {
      const target = targets.get(r.event_id);
      if (!target) continue;
      if (r.thread_id === "") unthreaded = Math.max(unthreaded, target.stream);
      else threadRead.set(r.thread_id, Math.max(threadRead.get(r.thread_id) ?? 0, target.stream));
    }
    return { unthreaded, threads: threadRead };
  }

  isRead(row: Pick<RowOf<"notifications">, "stream" | "thread_id">, read: { unthreaded: number; threads: Map<string, number> }) {
    return row.stream <= read.unthreaded || row.stream <= (read.threads.get(row.thread_id) ?? 0);
  }

  async unreadCounts(userId: string, roomId: string): Promise<UnreadCounts> {
    // https://github.com/k18k/katrix/issues/51: on a single instance the counts
    // are kept until the user's notifications or receipts in the room are written.
    const changes = this.hs.changes;
    if (!changes) return this.countUnread(userId, roomId);
    return changes.values.unreadCounts.get(`${userId}|${roomId}`, async () => freeze(await this.countUnread(userId, roomId)));
  }

  private async countUnread(userId: string, roomId: string) {
    const read = await this.readPositions(userId, roomId);
    const unthreaded = read.unthreaded;
    const rows = await this.hs.db.findMany("notifications", {
      where: [
        { field: "user_id", value: userId },
        { field: "room_id", value: roomId },
        { field: "stream", operator: "gt", value: unthreaded },
      ],
      // https://github.com/k18k/katrix/issues/36: whole rows (with each one's
      // JSON actions) were read on every sync to be counted; the counts need these three columns.
      fields: ["stream", "thread_id", "highlight"],
    });
    const room = { notification_count: 0, highlight_count: 0 };
    const threads: Record<string, { notification_count: number; highlight_count: number }> = {};
    for (const n of rows) {
      if (this.isRead(n, read)) continue;
      const bucket = n.thread_id === "main" ? room : (threads[n.thread_id] ??= { notification_count: 0, highlight_count: 0 });
      bucket.notification_count++;
      if (n.highlight) bucket.highlight_count++;
    }
    return { room, threads };
  }

  private async deliver(userId: string, ev: StoredEvent, state: StateMap, tweaks: Record<string, unknown>, pushers: RowOf<"pushers">[]) {
    const event = ev.pdu;
    const unread = (await this.unreadCounts(userId, event.room_id)).room.notification_count;
    for (const pusher of pushers) {
      const settings = pusher.pusher.data;
      if (pusher.pusher.kind !== "http" || !isObject(settings) || typeof settings.url !== "string") continue;
      const { url, format, ...data } = settings;
      const notification: Record<string, unknown> = {
        event_id: event.event_id,
        room_id: event.room_id,
        counts: { unread },
        devices: [{ app_id: pusher.app_id, pushkey: pusher.pushkey, pushkey_ts: Math.floor(Date.now() / 1000), data, tweaks }],
        prio: tweaks.highlight || tweaks.sound ? "high" : "low",
      };
      if (format !== "event_id_only") {
        notification.type = event.type;
        notification.sender = event.sender;
        notification.content = event.content;
        const name = getState(state, M.ROOM.NAME)?.content?.name;
        if (typeof name === "string") notification.room_name = name;
        const senderName = getState(state, M.ROOM.MEMBER, event.sender)?.content?.displayname;
        if (typeof senderName === "string") notification.sender_display_name = senderName;
        if (event.type === M.ROOM.MEMBER) {
          notification.membership = event.content?.membership;
          notification.user_is_target = event.state_key === userId;
        }
      }
      // https://github.com/k18k/katrix/issues/22: the gateway URL is chosen by the
      // user who set the pusher, so it goes through the address policy (no private addresses unless
      // allowPrivateAddresses lets them through; a gateway on this machine has to be allowed there).
      const res = await this.hs.publicFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notification }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.hs.logger.warn("Push gateway returned", res.status, "for", url);
        continue;
      }
      const body = (await res.json().catch(() => ({}))) as { rejected?: string[] };
      if (Array.isArray(body.rejected) && body.rejected.includes(pusher.pushkey)) {
        await this.hs.db.delete("pushers", [
          { field: "user_id", value: userId },
          { field: "app_id", value: pusher.app_id },
          { field: "pushkey", value: pusher.pushkey },
        ]);
      }
    }
  }

  /** Rows for `GET /notifications`. */
  async list(userId: string, opts: { from: number | null; limit: number; onlyHighlight: boolean }) {
    const where: WhereClause[] = [{ field: "user_id", value: userId }];
    if (opts.from !== null) where.push({ field: "stream", operator: "lt", value: opts.from });
    if (opts.onlyHighlight) where.push({ field: "highlight", value: true });
    const rows = await this.hs.db.findMany("notifications", { where, sortBy: { field: "stream", direction: "desc" }, limit: opts.limit });
    const out = [];
    const readByRoom = new Map<string, { unthreaded: number; threads: Map<string, number> }>();
    for (const row of rows) {
      const ev = await this.hs.rooms.getEvent(row.event_id);
      if (!ev) continue;
      let read = readByRoom.get(row.room_id);
      if (!read) readByRoom.set(row.room_id, (read = await this.readPositions(userId, row.room_id)));
      out.push({
        actions: row.actions,
        event: toClientEvent(ev.pdu),
        room_id: row.room_id,
        ts: row.ts,
        read: this.isRead(row, read),
        stream: row.stream,
      });
    }
    return out;
  }
}
