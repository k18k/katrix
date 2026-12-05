import { filterVisible } from "#core/visibility.ts";
import {
  isObject,
  M,
  UNSTABLE,
  type InvitedRoom,
  type JoinedRoom,
  type KnockedRoom,
  type LeftRoom,
  type SyncResponse,
} from "@katrix/shared";
import { errors } from "#core/errors.ts";
import { getState, type StateMap } from "#core/authrules.ts";
import { eventIdOf, previousMembership, splitStateKey, stateKey, strippedState, toClientEvent, type PDU } from "#core/events.ts";
import type { StoredEvent } from "#core/rooms.ts";
import type { Session } from "#core/auth.ts";
import type { Homeserver } from "#homeserver.ts";
import type { WhereClause } from "#storage/types.ts";
import type { ModelQuery, RowOf } from "#storage/database.ts";
import { readGroups } from "#storage/batch.ts";
import { trackedReads, type TrackedRead } from "#core/changes.ts";
import { Semaphore } from "#core/semaphore.ts";
import { longPoll } from "#api/longpoll.ts";
import { deviceListChangesQuery } from "#core/keys.ts";
import type { RequestContext, Router } from "#http/router.ts";
import { procedure } from "#http/procedure.ts";
import { body } from "#http/input.ts";
import { matchesFilter, roomAllowed, validateSyncFilter, type SyncFilter } from "#api/filters.ts";
import { readOnlyRules } from "#core/pushrules.ts";
import { fullProfile } from "#core/profile.ts";
import { inviteDecision } from "#core/invitefilter.ts";

interface SyncToken {
  pos: number;
  toDevice: number;
  /**
   * The response with this token delivered to-device messages, so a sync with it acknowledges
   * them. https://github.com/k18k/katrix/issues/42: every sync ran the delete,
   * though almost none had anything to acknowledge. Deletes cover all positions up to `toDevice`,
   * so messages delivered under an unmarked token go with the next acknowledgement.
   */
  ack?: boolean;
}

function parseSyncToken(raw: string | null) {
  if (!raw) return null;
  const m = /^s(\d+)(?:_(\d+))?(_a)?$/.exec(raw);
  if (!m) throw errors.invalidParam("Invalid since token");
  return { pos: Number(m[1]), toDevice: Number(m[2] ?? m[1]), ack: !!m[3] };
}

const formatToken = (t: SyncToken) => `s${t.pos}_${t.toDevice}${t.ack ? "_a" : ""}`;

async function loadFilter(hs: Homeserver, userId: string, raw: string | null) {
  if (!raw) return {};
  if (raw.trim().startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw errors.badJson("Invalid filter JSON");
    }
    return validateSyncFilter(parsed);
  }
  const row = await hs.db.findOne("filters", [
    { field: "user_id", value: userId },
    { field: "filter_id", value: raw },
  ]);
  if (!row) throw errors.notFound("Unknown filter");
  return row.filter;
}

/** A stripped state event as clients expect it. */
export function toStripped(ev: Pick<PDU, "type" | "state_key" | "sender" | "content">) {
  // Stripped state is state: the fallback only satisfies the type.
  return { type: ev.type, state_key: ev.state_key ?? "", sender: ev.sender, content: ev.content };
}

export interface SyncParams {
  session: Session;
  /**
   * MSC4222: return the state at the end of the timeline instead of `state`, under the
   * key matching the parameter the client used: `state_after` for the stable
   * `use_state_after`, `org.matrix.msc4222.state_after` for the unstable
   * `org.matrix.msc4222.use_state_after` (which matrix-js-sdk and Element send, and read
   * back only under the unstable key).
   */
  useStateAfter?: boolean;
  stateAfterKey?: "state_after" | typeof UNSTABLE.ORG.MATRIX.MSC4222.STATE_AFTER;
  ignored: Set<string>;
  since: SyncToken | null;
  to: number;
  filter: SyncFilter;
  fullState: boolean;
}

/** State snapshot ID in effect at stream position `pos` in a room (0 = empty). */
async function snapshotAt(hs: Homeserver, roomId: string, pos: number) {
  const rows = await hs.db.findMany("events", {
    where: [
      { field: "room_id", value: roomId },
      { field: "stream", operator: "lte", value: pos },
    ],
    sortBy: { field: "stream", direction: "desc" },
    limit: 1,
    // Only the snapshot ID: the event's JSON is not needed here (https://github.com/k18k/katrix/issues/33).
    fields: ["state_snapshot"],
  });
  return rows[0]?.state_snapshot ?? 0;
}

/** Build the timeline + state section of a room. */
export async function roomTimeline(hs: Homeserver, p: SyncParams, roomId: string, since: number | null, upTo: number) {
  const tf = p.filter.room?.timeline;
  const limit = tf?.limit ?? 10;
  const where: WhereClause[] = [
    { field: "room_id", value: roomId },
    { field: "stream", operator: "lte", value: upTo },
  ];
  if (since !== null) where.push({ field: "stream", operator: "gt", value: since });
  // https://github.com/k18k/katrix/issues/38: the state the client had at the
  // token does not depend on the timeline, so it is read alongside it rather than after it.
  const sinceIdsRead = since !== null ? snapshotAt(hs, roomId, since).then((id) => hs.rooms.snapshotIds(id)) : Promise.resolve({});
  // Every row read while walking the timeline, newest first and without gaps in (since, upTo]:
  // the state snapshots at the timeline's end and start come from these when they can.
  const scanned: RowOf<"events">[] = [];
  const events: StoredEvent[] = [];
  let limited = false;
  let cursor = upTo;
  const batchSize = Math.max(limit * 2, 20);
  // Walk backwards until we have `limit` visible, filtered events.
  for (;;) {
    const w = where.map((c) => (c.field === "stream" && c.operator === "lte" ? { ...c, value: cursor } : c));
    const rows = await hs.db.findMany("events", { where: w, sortBy: { field: "stream", direction: "desc" }, limit: batchSize });
    if (rows.length === 0) break;
    scanned.push(...rows);
    const stored = rows.map((r) => hs.rooms.rowToStored(r));
    const visible = await filterVisible(hs, p.session.userId, roomId, stored);
    const ok = new Map(visible.map((v) => [v.pdu.event_id, v]));
    let full = false;
    for (const raw of stored) {
      cursor = raw.stream - 1;
      const ev = ok.get(raw.pdu.event_id);
      if (!ev || !matchesFilter(tf, ev.pdu) || p.ignored.has(ev.pdu.sender)) continue;
      // Initial syncs order the timeline topologically (as Synapse does), so gather some slack
      // beyond `limit` from the stream to choose the topologically latest events from.
      if (events.length >= (since === null ? limit * 2 : limit)) {
        limited = true;
        full = true;
        break;
      }
      events.push(ev);
    }
    if (full || rows.length < batchSize) break;
  }
  if (since === null && events.length > limit) {
    events.sort((a, b) => (b.pdu.depth ?? 0) - (a.pdu.depth ?? 0) || b.stream - a.stream);
    events.length = limit;
    limited = true;
  }
  if (limit === 0 && events.length === 0) {
    const more = await hs.db.findMany("events", { where, limit: 1, fields: ["stream"] });
    limited = more.length > 0;
  }
  if (since === null) events.sort((a, b) => (a.pdu.depth ?? 0) - (b.pdu.depth ?? 0) || a.stream - b.stream);
  else events.reverse();
  // A gap (unfetched predecessors) inside the timeline: start the timeline at the newest
  // gap event and mark it limited, so the client paginates across the gap.
  let lastGap = -1;
  events.forEach((e, i) => {
    if (e.gap) lastGap = i;
  });
  if (lastGap >= 0) {
    events.splice(0, lastGap);
    limited = true;
  }
  const startPos = events.length ? Math.min(...events.map((e) => e.stream)) - 1 : upTo;
  // #38: the newest event at or before a position, with its state snapshot. The timeline walk read
  // the room's events from `upTo` down without gaps, so a scanned row answers it when one is old
  // enough; only otherwise is it a query.
  const newestAtOrBefore = async (pos: number) => {
    const row = scanned.find((r) => r.stream <= pos);
    if (row) return row;
    const rows = await hs.db.findMany("events", {
      where: [
        { field: "room_id", value: roomId },
        { field: "stream", operator: "lte", value: pos },
      ],
      sortBy: { field: "stream", direction: "desc" },
      limit: 1,
      // Only the snapshot ID: the event's JSON is not needed here (https://github.com/k18k/katrix/issues/33).
      fields: ["stream", "state_snapshot"],
    });
    return rows[0] ?? null;
  };
  const [atStart, atEnd] = await Promise.all([newestAtOrBefore(startPos), startPos === upTo ? null : newestAtOrBefore(upTo)]);
  const startSnapshot = atStart?.state_snapshot ?? 0;
  const endSnapshot = startPos === upTo ? startSnapshot : (atEnd?.state_snapshot ?? 0);
  if (!limited && events.length) {
    // Earlier events exist (even if not visible to us): the timeline is incomplete. When the
    // timeline's first event is also its earliest in the stream, the event found for its start
    // state answers this too (#38).
    if (events[0].stream === startPos + 1) limited = atStart !== null && (since === null || atStart.stream > since);
    else {
      const before = await hs.db.findMany("events", {
        where: [...where.filter((c) => c.operator !== "lte"), { field: "stream", operator: "lt", value: events[0].stream }],
        limit: 1,
        fields: ["stream"],
      });
      limited = before.length > 0;
    }
  }

  // State section (as Synapse computes it): state at the timeline's start, plus state at its
  // end that the timeline does not itself carry, minus what the client already had at `since`.
  // The end-state part covers state changes on forks merged into the timeline.
  const [startState, endState] = await Promise.all([hs.rooms.stateAtSnapshot(startSnapshot), hs.rooms.stateAtSnapshot(endSnapshot)]);
  const timelineIds = new Set(events.map((e) => e.pdu.event_id));
  for (const [key, ev] of endState) {
    if (timelineIds.has(ev.event_id) || startState.get(key)?.event_id === ev.event_id) continue;
    if (events.some((e) => e.pdu.state_key !== undefined && stateKey(e.pdu.type, e.pdu.state_key) === key)) continue;
    startState.set(key, ev);
  }
  const sinceIds: Record<string, string> = await sinceIdsRead;
  const sf = p.filter.room?.state;
  const lazy = !!sf?.lazy_load_members;
  const senders = new Set(events.map((e) => e.pdu.sender));
  senders.add(p.session.userId);
  const state: PDU[] = [];
  for (const [key, ev] of startState) {
    if (sinceIds[key] === ev.event_id) continue;
    const [type, sk] = splitStateKey(key);
    if (!matchesFilter(sf, ev)) continue;
    if (lazy && type === M.ROOM.MEMBER && !senders.has(sk)) continue;
    state.push(ev);
  }
  if (lazy) {
    // Partial-state rooms (MSC3902) may not know a sender's membership yet: use the one the
    // event itself was authorised by.
    for (const e of events) {
      const key = stateKey(M.ROOM.MEMBER, e.pdu.sender);
      if (startState.has(key) || state.some((s) => s.type === M.ROOM.MEMBER && s.state_key === e.pdu.sender)) continue;
      const auth = await hs.rooms.getPdus((e.pdu.auth_events ?? []).map(eventIdOf));
      const member = [...auth.values()].find((a) => a.type === M.ROOM.MEMBER && a.state_key === e.pdu.sender);
      if (member && matchesFilter(sf, member)) state.push(member);
    }
  }
  // MSC4222: state at the end of the timeline, relative to what the client had at `since`.
  const stateAfter: PDU[] = [];
  if (p.useStateAfter) {
    for (const [key, ev] of endState) {
      if (sinceIds[key] === ev.event_id) continue;
      const [type, sk] = splitStateKey(key);
      if (!matchesFilter(sf, ev)) continue;
      if (lazy && type === M.ROOM.MEMBER && !senders.has(sk)) continue;
      stateAfter.push(ev);
    }
  }
  return {
    stateAfter,
    timeline: {
      events: events.map((e) => hs.rooms.formatEvent(e, p.session, { includeRoomId: false })),
      limited,
      prev_batch: `s${startPos}`,
    },
    state,
    timelineEvents: events,
  };
}

export async function roomEphemeral(hs: Homeserver, p: SyncParams, roomId: string, prefetched?: RowOf<"receipts">[]) {
  const since = p.since?.pos ?? null;
  const typing = hs.typing.typingSince(roomId, since);
  const where: WhereClause[] = [{ field: "room_id", value: roomId }];
  if (since !== null) where.push({ field: "stream", operator: "gt", value: since });
  const receipts = (prefetched ?? (await hs.db.findMany("receipts", { where }))).filter((r) => r.stream <= p.to);
  /** By event, receipt type and user. */
  const content: Record<string, Record<string, Record<string, { ts: number; thread_id?: string }>>> = {};
  for (const r of receipts) {
    if (r.receipt_type === M.READ.PRIVATE && r.user_id !== p.session.userId) continue;
    const users = ((content[r.event_id] ??= {})[r.receipt_type] ??= {});
    // MSC4102: when receipts clash on one event, the unthreaded one wins.
    if (r.thread_id && users[r.user_id] && !users[r.user_id].thread_id) continue;
    users[r.user_id] = { ts: r.ts, ...(r.thread_id ? { thread_id: r.thread_id } : {}) };
  }
  return [
    ...(typing !== null && (since !== null || typing.length > 0) ? [{ type: M.TYPING, content: { user_ids: typing } }] : []),
    ...(Object.keys(content).length ? [{ type: M.RECEIPT, content }] : []),
  ].filter((e) => matchesFilter(p.filter.room?.ephemeral, e));
}

async function accountData(hs: Homeserver, p: SyncParams, roomId: string, prefetched?: RowOf<"account_data">[]) {
  const where: WhereClause[] = [
    { field: "user_id", value: p.session.userId },
    { field: "room_id", value: roomId },
  ];
  if (p.since && !p.fullState) where.push({ field: "stream", operator: "gt", value: p.since.pos });
  const rows = prefetched ?? (await hs.db.findMany("account_data", { where }));
  const filter = roomId ? p.filter.room?.account_data : p.filter.account_data;
  // Account data "deleted" by setting empty content is omitted from initial syncs.
  return rows
    .filter((r) => r.stream <= p.to && (p.since || Object.keys(r.content).length > 0))
    .map((r) => ({ type: r.type, content: r.content }))
    .filter((e) => matchesFilter(filter, e));
}

/** The state events a room summary is computed from: members for the counts and heroes, the name and alias for whether heroes are needed. */
const SUMMARY_TYPES = new Set<string>([M.ROOM.MEMBER, M.ROOM.NAME, M.ROOM.CANONICAL_ALIAS]);

/**
 * What a room's summary is made of, by state map: the room service replaces a room's map when its state changes, so a
 * map's members never change. A join wakes every member of the room, and each of their syncs needed the same lists.
 */
const summaryParts = new WeakMap<StateMap, { joined: number; invited: number; members: string[]; named: boolean }>();

function summaryPartsOf(state: StateMap) {
  const known = summaryParts.get(state);
  if (known) return known;
  let joined = 0;
  let invited = 0;
  /** Joined and invited members, in state order: the first of them become the heroes. */
  const members: string[] = [];
  for (const [key, ev] of state) {
    const [type, sk] = splitStateKey(key);
    if (type !== M.ROOM.MEMBER) continue;
    const m = ev.content?.membership;
    if (m === "join") joined++;
    if (m === "invite") invited++;
    if (m === "join" || m === "invite") members.push(sk);
  }
  const named = !!(getState(state, M.ROOM.NAME)?.content?.name || getState(state, M.ROOM.CANONICAL_ALIAS)?.content?.alias);
  const parts = { joined, invited, members, named };
  summaryParts.set(state, parts);
  return parts;
}

export async function roomSummary(hs: Homeserver, roomId: string, userId: string) {
  const { joined, invited, members, named } = summaryPartsOf(await hs.rooms.currentState(roomId));
  const counts = { [M.JOINED_MEMBER_COUNT]: joined, [M.INVITED_MEMBER_COUNT]: invited };
  if (named) return counts;
  const heroes: string[] = [];
  for (const m of members) {
    if (heroes.length === 5) break;
    if (m !== userId) heroes.push(m);
  }
  return { ...counts, [M.HEROES]: heroes.sort() };
}

/**
 * What changed for the user since the token, for all of their rooms at once: the rooms with new
 * events or newly complete state, and the new receipts and account data by room.
 *
 * https://github.com/k18k/katrix/issues/33: an incremental sync queried every
 * joined room (timeline, receipts, account data) and only then found that most had nothing new,
 * so a sync cost as many queries as the user had rooms, each time a long-poll woke up. These few
 * queries find the rooms that changed, and only those are built.
 */
/** One-time key counts by algorithm, as /sync reports them (signed_curve25519 always present). */
function countAlgorithms(rows: { algorithm: string }[]) {
  const counts: Record<string, number> = { signed_curve25519: 0 };
  for (const r of rows) counts[r.algorithm] = (counts[r.algorithm] ?? 0) + 1;
  return counts;
}

async function changesSince(
  hs: Homeserver,
  p: SyncParams,
  memberships: RowOf<"memberships">[],
  since: number,
  accountRows: RowOf<"account_data">[],
) {
  const joined = memberships.filter((m) => m.membership === "join").map((m) => m.room_id);
  const anyMembership = [...new Set(memberships.map((m) => m.room_id))];
  const range = [
    { field: "stream", operator: "gt" as const, value: since },
    { field: "stream", operator: "lte" as const, value: p.to },
  ];
  // https://github.com/k18k/katrix/issues/51: on a single instance, the change
  // tracker knows which rooms had new events, receipts, completed state or membership changes after
  // the token; only those are asked about, and usually there are none. In a cluster, all are.
  const logs = hs.changes?.logs;
  const mayHaveChanged = (log: keyof NonNullable<typeof logs>, rooms: string[]) => (logs ? logs[log].filterChanged(rooms, since) : rooms);
  // https://github.com/k18k/katrix/issues/34: these reads go to the database
  // together. IN lists are chunked, so a user in thousands of rooms stays within parameter limits.
  const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / 500) }, (_, i) => list.slice(i * 500, i * 500 + 500));
  const inRooms = (chunk: string[]) => ({ field: "room_id", operator: "in" as const, value: chunk });
  // When the log knows every change after the token, a room it names had a new event: asking the database only confirmed
  // it, once per sync. A room whose event came after `p.to` is built for nothing and sends nothing.
  const eventRooms = mayHaveChanged("roomEvents", joined);
  // PoC: with inboxes, the rooms with new events are those with rows in the user's inbox (the caller adds them).
  const knownEventRooms = !hs.config.inbox && logs?.roomEvents.knowsAfter(since) ? eventRooms : [];
  const rows = await readGroups(hs.db, {
    events: (hs.config.inbox || knownEventRooms.length ? [] : chunks(eventRooms)).map(
      (chunk) => ({ model: "events", opts: { where: [inRooms(chunk), ...range], fields: ["room_id"] } }) satisfies ModelQuery<"events">,
    ),
    receipts: chunks(mayHaveChanged("roomReceipts", joined)).map(
      (chunk) => ({ model: "receipts", opts: { where: [inRooms(chunk), ...range] } }) satisfies ModelQuery<"receipts">,
    ),
    // Rooms whose state became complete are sent again as if newly joined (MSC3902).
    completed: chunks(mayHaveChanged("roomPartialState", joined)).map(
      (chunk) =>
        ({
          model: "partial_state_rooms",
          opts: { where: [inRooms(chunk), { field: "completed_stream", operator: "gt", value: since }], fields: ["room_id"] },
        }) satisfies ModelQuery<"partial_state_rooms">,
    ),
    // Membership changes in the user's rooms (presence, profiles and device lists use them).
    members: chunks(mayHaveChanged("roomMembers", anyMembership)).map(
      (chunk) =>
        ({
          model: "memberships",
          opts: { where: [inRooms(chunk), { field: "stream", operator: "gt", value: since }] },
        }) satisfies ModelQuery<"memberships">,
    ),
  });
  const touched = new Set<string>(knownEventRooms);
  for (const r of [...rows.events, ...rows.receipts, ...rows.completed]) touched.add(r.room_id);
  const receipts = Map.groupBy(rows.receipts, (r) => r.room_id);
  for (const r of accountRows) if (r.room_id) touched.add(r.room_id);
  const accountData = Map.groupBy(accountRows, (r) => r.room_id);
  return { touched, receipts, accountData, memberChanges: rows.members };
}

/**
 * PoC: a joined room's section from the user's inbox: the rows are the timeline, and nothing is looked up to decide what
 * the user may see or what changed (that was decided when the rows were written).
 */
async function inboxRoom(
  hs: Homeserver,
  p: SyncParams,
  room: {
    roomId: string;
    initial: boolean;
    rows: RowOf<"user_inbox_events">[];
    states: RowOf<"user_inbox_states">[];
    ephemeral: Awaited<ReturnType<typeof roomEphemeral>>;
    accountData: Awaited<ReturnType<typeof accountData>>;
  },
) {
  const tf = p.filter.room?.timeline;
  const limit = tf?.limit ?? 10;
  const stored = await hs.rooms.getEvents(room.rows.map((r) => r.event_id));
  const wanted = room.rows.flatMap((r) => {
    const ev = stored.get(r.event_id);
    return ev && matchesFilter(tf, ev.pdu) && !p.ignored.has(ev.pdu.sender) ? [ev] : [];
  });
  const events = limit > 0 ? wanted.slice(-limit) : [];
  if (!room.initial && !events.length && !room.ephemeral.length && !room.accountData.length) return null;
  const inTimeline = new Set(events.map((e) => e.pdu.event_id));
  const statePdus = await hs.rooms.getPdus(room.states.map((r) => r.event_id));
  const state = [...statePdus.values()].filter((e) => !inTimeline.has(e.event_id) && matchesFilter(p.filter.room?.state, e));
  const stateEvents = { events: state.map((e) => toClientEvent(e, { includeRoomId: false })) };
  const changesSummary = events.some((e) => e.pdu.state_key !== undefined && SUMMARY_TYPES.has(e.pdu.type));
  return {
    timeline: {
      events: events.map((e) => hs.rooms.formatEvent(e, p.session, { includeRoomId: false })),
      limited: room.initial || events.length < wanted.length,
      prev_batch: `s${events.length ? events[0].stream - 1 : p.to}`,
    },
    ...(p.useStateAfter ? { [p.stateAfterKey ?? "state_after"]: stateEvents } : { state: stateEvents }),
    ephemeral: { events: room.ephemeral },
    account_data: { events: room.accountData },
    ...(room.initial || changesSummary ? { summary: await roomSummary(hs, room.roomId, p.session.userId) } : {}),
    unread_notifications: hs.inbox.unreadCounts(p.session.userId, room.roomId),
  } satisfies JoinedRoom;
}

/** Presence or device-list changes after a token read without a user filter, at most (#44). */
const RECENT_CHANGES = 500;

/** How many of a sync's joined rooms are built at once (#38). */
const JOINED_ROOMS_AT_ONCE = 8;

/** `fn` over `items` with at most `limit` running at once; results in input order. */
async function mapConcurrently<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function buildSync(hs: Homeserver, p: SyncParams) {
  const userId = p.session.userId;
  const since = p.since?.pos ?? null;
  const incremental = since !== null && !p.fullState;
  const deviceWhere = [
    { field: "user_id", value: userId },
    { field: "device_id", value: p.session.deviceId },
  ];
  // https://github.com/k18k/katrix/issues/34: the reads that need only the user
  // and the token, in one round trip. Acknowledging to-device messages (a delete of positions up
  // to the previous token) runs alongside: it touches none of the rows read here.
  const acknowledged = p.since?.ack
    ? hs.db.delete("to_device", [...deviceWhere, { field: "stream", operator: "lte", value: p.since.toDevice }])
    : Promise.resolve(0);
  // https://github.com/k18k/katrix/issues/51: on a single instance, the change
  // tracker answers the reads whose result it knows: values kept since they last changed (the
  // user's rooms, ignored users, key counts), and nothing new where nothing was written after the
  // token (to-device messages, account data).
  const device = `${userId}|${p.session.deviceId}`;
  const accountDataAfter = (after: number) =>
    ({
      query: {
        model: "account_data",
        opts: {
          where: [
            { field: "user_id", value: userId },
            { field: "stream", operator: "gt", value: after },
          ],
        },
      },
      unlessChanged: { log: "accountData", key: userId, after },
    }) satisfies TrackedRead;
  const [memberships, ignoredRows, toDeviceRows, oneTimeKeyRows, fallbackRows, accountRows = []] = await trackedReads(hs.db, hs.changes, [
    {
      query: { model: "memberships", opts: { where: [{ field: "user_id", value: userId }] } },
      cached: { name: "userMemberships", key: userId },
    },
    {
      query: {
        model: "account_data",
        opts: {
          where: [
            { field: "user_id", value: userId },
            { field: "room_id", value: "" },
            { field: "type", value: M.IGNORED_USER_LIST },
          ],
        },
      },
      cached: { name: "ignoredUsers", key: userId },
    },
    {
      query: {
        model: "to_device",
        opts: {
          where: [...deviceWhere, { field: "stream", operator: "gt", value: p.since?.toDevice ?? 0 }],
          sortBy: { field: "stream", direction: "asc" },
          limit: 100,
        },
      },
      unlessChanged: { log: "toDevice", key: device, after: p.since?.toDevice ?? 0 },
    },
    {
      query: { model: "one_time_keys", opts: { where: [...deviceWhere, { field: "fallback", value: false }], fields: ["algorithm"] } },
      cached: { name: "oneTimeKeys", key: device },
    },
    {
      query: { model: "fallback_keys", opts: { where: [...deviceWhere, { field: "used", value: false }], fields: ["algorithm"] } },
      cached: { name: "fallbackKeys", key: device },
    },
    ...(incremental ? [accountDataAfter(since)] : []),
  ]);
  const ignoredUsers = ignoredRows[0]?.content.ignored_users;
  p = { ...p, ignored: new Set(isObject(ignoredUsers) ? Object.keys(ignoredUsers) : []) };
  const changes = incremental ? await changesSince(hs, p, memberships, since, accountRows) : null;
  // PoC: the user's inbox since the token (or its newest rows, for a first sync): the events to send, by room.
  const inbox = !hs.config.inbox
    ? null
    : incremental
      ? await hs.inbox.since(userId, since, p.to)
      : await hs.inbox.latest(userId, p.to, 500);
  let inboxStates = hs.config.inbox && !incremental ? await hs.inbox.states(userId) : null;
  if (inbox && changes) for (const roomId of inbox.keys()) changes.touched.add(roomId);
  // Membership changes since the token in the user's rooms: needed for presence, profiles and
  // device lists alike, so read once for this request.
  let memberChangesRead: Promise<RowOf<"memberships">[]> | null = changes ? Promise.resolve(changes.memberChanges) : null;
  const memberChanges = () => (memberChangesRead ??= hs.rooms.membershipChangesSince(userId, since ?? 0, memberships));
  const join: Record<string, JoinedRoom> = {};
  const invite: Record<string, InvitedRoom> = {};
  const leave: Record<string, LeftRoom> = {};
  const knock: Record<string, KnockedRoom> = {};
  let empty = true;
  const joinedBuilds: RowOf<"memberships">[] = [];

  for (const m of memberships) {
    if (m.stream > p.to || !roomAllowed(p.filter, m.room_id)) continue;
    const roomId = m.room_id;
    const changed = since === null || m.stream > since;

    if (m.membership === "join") {
      // Nothing new in this room since the token: leave it out without asking the database.
      if (changes && !changed && !changes.touched.has(roomId) && hs.typing.typingSince(roomId, since) === null) continue;
      joinedBuilds.push(m);
    } else if (m.membership === "invite") {
      if (!changed && !p.fullState) continue;
      // Invites to rooms on other servers are stored as outliers.
      const pdu = await hs.rooms.getPdu(m.event_id);
      if (!pdu || p.ignored.has(pdu.sender)) continue;
      if ((await inviteDecision(hs, userId, pdu.sender)) !== "allow") continue;
      // Clients get stripped state events only (type, state_key, sender, content).
      const stripped = [...strippedState(pdu, "invite_room_state"), toStripped(pdu)];
      invite[roomId] = { invite_state: { events: stripped } };
      empty = false;
    } else if (m.membership === "knock") {
      if (!changed && !p.fullState) continue;
      const knockPdu = await hs.rooms.getPdu(m.event_id);
      const ev = knockPdu ? { pdu: knockPdu } : null;
      if (!ev) continue;
      knock[roomId] = { knock_state: { events: [...strippedState(ev.pdu, "knock_room_state"), toStripped(ev.pdu)] } };
      empty = false;
    } else {
      // leave or ban
      if (m.forgotten && since === null) continue;
      if (since === null ? !p.filter.room?.include_leave : m.stream <= since) continue;
      const { timeline, state } = await roomTimeline(hs, p, roomId, since, m.stream);
      // Leaves of rooms we never joined (e.g. rejected remote invites) are outliers.
      const tf = p.filter.room?.timeline;
      if (!(await hs.rooms.exists(roomId)) && (tf?.limit ?? 10) > 0 && !timeline.events.some((e) => e.event_id === m.event_id)) {
        const leavePdu = await hs.rooms.getPdu(m.event_id);
        if (leavePdu && matchesFilter(tf, leavePdu)) timeline.events.push(toClientEvent(leavePdu, { includeRoomId: false }));
      }
      leave[roomId] = {
        timeline,
        state: { events: state.map((e) => toClientEvent(e, { includeRoomId: false })) },
        account_data: { events: await accountData(hs, p, roomId, changes ? (changes.accountData.get(roomId) ?? []) : undefined) },
      };
      empty = false;
    }
  }

  // https://github.com/k18k/katrix/issues/38: the changed rooms were built one
  // after another, each with its reads in sequence, so a sync took as many round trips as its
  // rooms had reads. They are built concurrently now (a few at a time, so an initial sync of many
  // rooms does not take the whole database pool), and a room's independent reads run together.
  const joinedRoom = async (m: RowOf<"memberships">) => {
    const roomId = m.room_id;
    // MSC3902: without lazy-loaded members the room is withheld until its full state is known,
    // and then sent as if newly joined.
    if (!p.filter.room?.state?.lazy_load_members && (await hs.partialState.isPartial(roomId))) return null;
    const completedAt = await hs.partialState.completedAt(roomId);
    const initial =
      since === null || p.fullState || m.stream > since || (completedAt !== null && completedAt > since && completedAt <= p.to);
    // The summary is built from the room's whole state. It is sent with a room's first sync and whenever the events sent
    // could change it; clients keep the last one (as with Synapse, which sends it only then, and only with lazy loading).
    if (inbox) {
      if (initial) inboxStates ??= await hs.inbox.states(userId);
      return inboxRoom(hs, p, {
        roomId,
        initial,
        rows: inbox.get(roomId) ?? [],
        states: initial ? (inboxStates?.get(roomId) ?? []) : [],
        ephemeral: await roomEphemeral(hs, p, roomId, changes ? (changes.receipts.get(roomId) ?? []) : undefined),
        accountData: await accountData(hs, p, roomId, changes ? (changes.accountData.get(roomId) ?? []) : undefined),
      });
    }
    const summaryRead = initial ? roomSummary(hs, roomId, userId) : null;
    const [{ timeline, state, stateAfter, timelineEvents }, ephemeral, roomAccountData, counts] = await Promise.all([
      roomTimeline(hs, p, roomId, initial ? null : since, p.to),
      roomEphemeral(hs, p, roomId, changes ? (changes.receipts.get(roomId) ?? []) : undefined),
      accountData(hs, p, roomId, changes ? (changes.accountData.get(roomId) ?? []) : undefined),
      hs.push.unreadCounts(userId, roomId),
    ]);
    if (
      !initial &&
      timelineEvents.length === 0 &&
      state.length === 0 &&
      stateAfter.length === 0 &&
      ephemeral.length === 0 &&
      roomAccountData.length === 0
    )
      return null;
    const stateSection = p.useStateAfter
      ? { [p.stateAfterKey ?? "state_after"]: { events: stateAfter.map((e) => toClientEvent(e, { includeRoomId: false })) } }
      : { state: { events: state.map((e) => toClientEvent(e, { includeRoomId: false })) } };
    const changesSummary = (e: PDU) => e.state_key !== undefined && SUMMARY_TYPES.has(e.type);
    const summaryChanged = [...state, ...stateAfter, ...timelineEvents.map((e) => e.pdu)].some(changesSummary);
    const summary = summaryRead ? await summaryRead : summaryChanged ? await roomSummary(hs, roomId, userId) : undefined;
    const room: JoinedRoom = {
      timeline,
      ...stateSection,
      ephemeral: { events: ephemeral },
      account_data: { events: roomAccountData },
      ...(summary ? { summary } : {}),
    };
    if (p.filter.room?.timeline?.unread_thread_notifications) {
      room.unread_notifications = counts.room;
      if (Object.keys(counts.threads).length) room.unread_thread_notifications = counts.threads;
    } else {
      // Without thread-aware clients, thread notifications count towards the room.
      const total = { ...counts.room };
      for (const t of Object.values(counts.threads)) {
        total.notification_count += t.notification_count;
        total.highlight_count += t.highlight_count;
      }
      room.unread_notifications = total;
    }
    return room;
  };
  const built = await mapConcurrently(joinedBuilds, JOINED_ROOMS_AT_ONCE, joinedRoom);
  joinedBuilds.forEach((m, i) => {
    if (!built[i]) return;
    join[m.room_id] = built[i];
    empty = false;
  });

  const globalAccountData = await accountData(hs, p, "", changes ? (changes.accountData.get("") ?? []) : undefined);
  if (since === null && !globalAccountData.some((e) => e.type === M.PUSH_RULES)) {
    globalAccountData.push({ type: M.PUSH_RULES, content: { global: await readOnlyRules(hs, userId) } });
  }
  if (globalAccountData.length) empty = false;

  // To-device: everything up to the previous token is acknowledged (above); deliver new messages.
  await acknowledged;
  const toDevice = toDeviceRows.filter((r) => r.stream <= p.to);
  const nextToDevice = toDevice.length ? toDevice[toDevice.length - 1].stream : (p.since?.toDevice ?? 0);
  if (toDevice.length) empty = false;

  // Presence for users sharing rooms, and (incrementally) device-list changes: one batch (#34).
  const presenceEvents = [];
  const wantPresence = !p.filter.presence?.types || p.filter.presence.types.length > 0;
  const sharing = await hs.rooms.usersSharingRooms(userId);
  const joinedRooms = memberships.filter((m) => m.membership === "join").map((m) => m.room_id);
  // Users we started sharing a room with since the last sync get their presence sent regardless of age.
  const newlyShared = new Set<string>();
  if (since !== null && wantPresence) {
    const myRooms = new Set(joinedRooms);
    for (const c of await memberChanges()) {
      if (c.membership !== "join" || !myRooms.has(c.room_id)) continue;
      if (c.user_id === userId) for (const u of await hs.rooms.joinedMembers(c.room_id)) newlyShared.add(u);
      else newlyShared.add(c.user_id);
    }
  }
  const sharingList = [...sharing];
  // Initially everyone's presence. Afterwards only what changed since the token: presence and
  // device lists rarely change, so this is usually nothing.
  // https://github.com/k18k/katrix/issues/44: asking for the changes of the
  // users sharing a room made the database look each of them up to find nothing, which took most
  // of its time under load. The changes after the token come through an index on `stream` instead,
  // and those of users not sharing a room are dropped here; only when there are many (a token from
  // long ago) are they asked for per user.
  const recent = <M extends "presence" | "device_list_changes">(model: M) =>
    ({
      model,
      opts: {
        where: [{ field: "stream", operator: "gt", value: since! }],
        sortBy: { field: "stream", direction: "asc" },
        limit: RECENT_CHANGES + 1,
      },
    }) satisfies ModelQuery<M>;
  // On a single instance the change log knows whose presence changed after the token (#51): only theirs is read. While
  // users come online, every sync otherwise read the whole server's recent changes to keep the few it shares a room with.
  const presenceLog = hs.changes?.logs.presence;
  const changedUsers = since !== null && presenceLog?.knowsAfter(since) ? presenceLog.filterChanged(sharingList, since) : null;
  const presenceQuery: ModelQuery<"presence"> = !wantPresence
    ? { model: "presence", opts: { where: [{ field: "user_id", operator: "in", value: [] }] } }
    : since === null
      ? { model: "presence", opts: { where: [{ field: "user_id", operator: "in", value: sharingList }] } }
      : changedUsers
        ? {
            model: "presence",
            opts: {
              where: [
                { field: "user_id", operator: "in", value: changedUsers },
                { field: "stream", operator: "gt", value: since },
              ],
            },
          }
        : recent("presence");
  const deviceListsAfter = (after: number) =>
    ({ query: recent("device_list_changes"), unlessChanged: { log: "deviceLists", key: "*", after } }) satisfies TrackedRead;
  // #51: and not at all when the change tracker knows that none happened after the token.
  let [presenceRows, newlySharedPresence, deviceRows = []] = await trackedReads(hs.db, hs.changes, [
    since === null ? { query: presenceQuery } : { query: presenceQuery, unlessChanged: { log: "presence", key: "*", after: since } },
    { query: { model: "presence", opts: { where: [{ field: "user_id", operator: "in", value: [...newlyShared] }] } } },
    ...(since !== null ? [deviceListsAfter(since)] : []),
  ]);
  if (since !== null) {
    if (presenceRows.length > RECENT_CHANGES)
      presenceRows = await hs.db.findMany("presence", {
        where: [
          { field: "user_id", operator: "in", value: sharingList },
          { field: "stream", operator: "gt", value: since },
        ],
      });
    else presenceRows = presenceRows.filter((r) => sharing.has(r.user_id));
    if (deviceRows.length > RECENT_CHANGES)
      deviceRows = await hs.db.findMany("device_list_changes", deviceListChangesQuery(sharing, since));
  }
  if (wantPresence) {
    const seen = new Set<string>();
    for (const row of [...presenceRows, ...newlySharedPresence]) {
      if (seen.has(row.user_id)) continue;
      seen.add(row.user_id);
      if (row.stream > p.to) continue;
      const content = {
        presence: row.presence,
        last_active_ago: Date.now() - row.last_active_ts,
        ...(row.status_msg ? { status_msg: row.status_msg } : {}),
        ...(row.presence === "online" ? { currently_active: true } : {}),
      };
      const ev = { type: M.PRESENCE, sender: row.user_id, content };
      if (matchesFilter(p.filter.presence, ev)) presenceEvents.push(ev);
    }
  }
  if (presenceEvents.length) empty = false;

  const profileUpdates = await profileUpdatesFor(hs, p, memberships, memberChanges);
  if (profileUpdates) empty = false;

  const body: SyncResponse = {
    next_batch: formatToken({ pos: p.to, toDevice: nextToDevice, ack: toDevice.length > 0 }),
    // Empty sections are omitted, as clients (and Synapse) expect.
    rooms: Object.fromEntries(Object.entries({ join, invite, leave, knock }).filter(([, v]) => Object.keys(v).length)),
    presence: { events: presenceEvents },
    account_data: { events: globalAccountData },
    to_device: { events: toDevice.map((r) => ({ sender: r.sender, type: r.type, content: r.content })) },
    device_one_time_keys_count: countAlgorithms(oneTimeKeyRows),
    device_unused_fallback_key_types: [...new Set(fallbackRows.map((r) => r.algorithm))],
    ...(profileUpdates ? { [UNSTABLE.ORG.MATRIX.MSC4429.USERS]: profileUpdates } : {}),
  };
  if (since !== null) {
    const lists = await hs.keys.changesSince(userId, since, p.to, { memberChanges: await memberChanges(), deviceRows, joinedRooms });
    body.device_lists = lists;
    if (lists.changed.length || lists.left.length) empty = false;
  }
  return { body, empty, nextToDevice };
}

// https://github.com/k18k/katrix/issues/35: a message wakes every member's
// /sync at once, and each queued its reads for the database pool together, ahead of any send or
// join that arrived meanwhile. Only maxConcurrentSyncs responses are built at once per process;
// the others wait here, which costs nothing, and other requests keep getting connections.
const slots = new WeakMap<Homeserver, Semaphore>();
function syncSlots(hs: Homeserver) {
  let s = slots.get(hs);
  if (!s) slots.set(hs, (s = new Semaphore(hs.config.maxConcurrentSyncs)));
  return s;
}

async function sync(ctx: RequestContext) {
  const hs = ctx.hs;
  const session = await ctx.auth();
  const filter = await loadFilter(hs, session.userId, ctx.query.get("filter"));
  const since = parseSyncToken(ctx.query.get("since"));
  const fullState = ctx.query.get("full_state") === "true";
  const timeout = Math.min(Math.max(Number.parseInt(ctx.query.get("timeout") ?? "0", 10) || 0, 0), hs.config.maxSyncTimeoutMs);
  const setPresence = ctx.query.get("set_presence") ?? "online";
  if (setPresence !== "offline") await touchPresence(hs, session.userId, setPresence);

  // buildSync reads the ignored-users list with its other reads (#34).
  const ignored = new Set<string>();
  const stable = ctx.query.get("use_state_after") === "true";
  const unstable = ctx.query.get(UNSTABLE.ORG.MATRIX.MSC4222.USE_STATE_AFTER) === "true";
  const useStateAfter = stable || unstable;
  const stateAfterKey = stable ? "state_after" : UNSTABLE.ORG.MATRIX.MSC4222.STATE_AFTER;
  const { value } = await longPoll(hs, session.userId, timeout, ctx.request.signal, async (to) => {
    const { body, empty } = await syncSlots(hs).run(() =>
      buildSync(hs, { session, ignored, since, to, filter, fullState, useStateAfter, stateAfterKey }),
    );
    return { value: body, done: !since || !empty || fullState };
  });
  return value;
}

// https://github.com/k18k/katrix/issues/26: last_active_ts was written on every
// /sync, i.e. once per request of every online user, and those writes took about half of the
// event loop under load. It only feeds last_active_ago, which the spec calls approximate, so it is
// refreshed at most once a minute (Synapse's granularity too).
const LAST_ACTIVE_GRANULARITY_MS = 60_000;

async function touchPresence(hs: Homeserver, userId: string, presence: string) {
  const state = presence === "unavailable" ? "unavailable" : "online";
  // #51: the row is kept until it is written (single instance only).
  const read = () => hs.db.findOne("presence", [{ field: "user_id", value: userId }]);
  const row = hs.changes ? await hs.changes.values.presenceRow.get(userId, read) : await read();
  if (row && row.presence === state) {
    if (Date.now() - row.last_active_ts >= LAST_ACTIVE_GRANULARITY_MS)
      await hs.db.update("presence", [{ field: "user_id", value: userId }], { last_active_ts: Date.now() });
    return;
  }
  const stream = await hs.streams.write(async (stream) => {
    await hs.db.upsert("presence", {
      user_id: userId,
      presence: state,
      status_msg: row?.status_msg ?? null,
      last_active_ts: Date.now(),
      stream,
    });
    return stream;
  });
  // #50: the users sharing a room see the change in their next sync; wake them for it.
  hs.notifier.notify([userId, ...(await hs.rooms.usersSharingRooms(userId))], stream);
  // https://github.com/k18k/katrix/issues/125: background failures here were discarded with .catch(() => {}), so a lost publish or
  // federation update left no trace; they are logged now, and deliberate ones carry a ts-pro-exception.
  await hs.federation
    .onPresence(userId, state, row?.status_msg ?? null)
    .catch((err) => hs.logger.warn("Presence update to federation failed", err));
}

export function registerSyncRoutes(r: Router) {
  // https://github.com/k18k/katrix/issues/128: the response was assembled as Record<string, any>; it is bound to the shared
  // endpoint map now, so the server and the client cannot disagree on its shape.
  r.client("GET", "/sync", procedure({ endpoint: "GET /v3/sync", handler: sync }));

  // Filters are checked by validateSyncFilter, shared with filters given inline to /sync.
  r.client(
    "POST",
    "/user/:userId/filter",
    procedure({
      auth: "user",
      input: body({}),
      handler: async (ctx) => {
        const s = ctx.session;
        if (ctx.params.userId !== s.userId) throw errors.forbidden("Cannot create filters for other users");
        const filter = validateSyncFilter(ctx.input);
        const existing = await ctx.hs.db.findMany("filters", { where: [{ field: "user_id", value: s.userId }] });
        const filterId = String(existing.reduce((max, f) => Math.max(max, Number(f.filter_id) || 0), 0) + 1);
        await ctx.hs.db.create("filters", { user_id: s.userId, filter_id: filterId, filter });
        return { filter_id: filterId };
      },
    }),
  );

  r.client(
    "GET",
    "/user/:userId/filter/:filterId",
    procedure({
      auth: "user",
      handler: async (ctx) => {
        const s = ctx.session;
        if (ctx.params.userId !== s.userId) throw errors.forbidden("Cannot read filters of other users");
        const row = await ctx.hs.db.findOne("filters", [
          { field: "user_id", value: s.userId },
          { field: "filter_id", value: ctx.params.filterId },
        ]);
        if (!row) throw errors.notFound("Unknown filter");
        return row.filter;
      },
    }),
  );
}

/**
 * MSC4429: profile changes of users sharing a room, limited to the fields the filter asks for.
 * The initial sync carries current values; users we no longer share any room with get `null`.
 */
async function profileUpdatesFor(
  hs: Homeserver,
  p: SyncParams,
  memberships: RowOf<"memberships">[],
  memberChanges: () => Promise<RowOf<"memberships">[]>,
) {
  const ids = (p.filter.profile_fields ?? p.filter[UNSTABLE.ORG.MATRIX.MSC4429.PROFILE_FIELDS])?.ids;
  if (!Array.isArray(ids) || !ids.length) return null;
  const wanted = new Set(ids.filter((x) => typeof x === "string"));
  const since = p.since?.pos ?? null;
  const sharing = await hs.rooms.usersSharingRooms(p.session.userId);
  const out: Record<string, { profile_updates: Record<string, unknown> | null }> = {};
  const add = (userId: string, field: string, value: unknown) => {
    const updates = (out[userId] ??= { profile_updates: {} }).profile_updates;
    if (updates) updates[field] = value ?? null;
  };
  // Users whose profile we must send in full: everyone on initial sync, newly shared users otherwise.
  const full = new Set<string>(since === null ? sharing : []);
  if (since !== null) {
    const myRooms = new Set(memberships.filter((m) => m.membership === "join").map((m) => m.room_id));
    const changes = await memberChanges();
    for (const c of changes) {
      if (c.stream > p.to || c.user_id === p.session.userId) continue;
      if (c.membership === "join" && myRooms.has(c.room_id)) {
        // Profile changes re-send the join; only an actual new join counts as newly shared.
        const ev = await hs.rooms.getEvent(c.event_id);
        if (!ev || previousMembership(ev.pdu) !== "join") full.add(c.user_id);
      } else if (!sharing.has(c.user_id) && (myRooms.has(c.room_id) || memberships.some((m) => m.room_id === c.room_id)))
        out[c.user_id] = { profile_updates: null };
    }
    const rows = await hs.db.findMany("profile_fields", { where: [{ field: "stream", operator: "gt", value: since }] });
    for (const row of rows) {
      if (row.stream > p.to || !wanted.has(row.field) || !sharing.has(row.user_id) || full.has(row.user_id)) continue;
      add(row.user_id, row.field, row.value);
    }
  }
  for (const userId of full) {
    if (!sharing.has(userId) || !hs.isLocalUser(userId)) continue;
    const profile = (await fullProfile(hs, userId)) ?? {};
    for (const field of wanted) if (profile[field] !== undefined) add(userId, field, profile[field]);
  }
  return Object.keys(out).length ? out : null;
}
