import { M, stringOrUndefined } from "@katrix/shared";
import { getState, membershipOf } from "#core/authrules.ts";
import { stateKey } from "#core/events.ts";
import type { StoredEvent } from "#core/rooms.ts";
import type { Homeserver } from "#homeserver.ts";

// https://github.com/k18k/katrix/issues/131: these were methods of RoomService (core/rooms.ts), which also stores events
// and keeps state and caches. What a user may see is decided from the room service's public reads only.

/** Filter events down to those `userId` may see according to history visibility. */
export async function filterVisible(hs: Homeserver, userId: string | null, roomId: string, events: StoredEvent[]) {
  if (events.length === 0) return events;
  let memberHistory: { stream: number; membership: string }[] | null = null;
  const loadHistory = async () => {
    if (memberHistory) return memberHistory;
    if (!userId) return (memberHistory = []);
    const rows = await hs.db.findMany("events", {
      where: [
        { field: "room_id", value: roomId },
        { field: "type", value: M.ROOM.MEMBER },
        { field: "state_key", value: userId },
      ],
    });
    return (memberHistory = rows.map((r) => ({
      stream: r.stream,
      membership: stringOrUndefined(r.json.content?.membership) ?? "leave",
    })));
  };
  const out: StoredEvent[] = [];
  for (const raw of events) {
    const ids = await hs.rooms.snapshotIds(raw.snapshot);
    let membership = "leave";
    if (userId) {
      const memId = ids[stateKey(M.ROOM.MEMBER, userId)];
      membership = memId ? (stringOrUndefined((await hs.rooms.getEvent(memId))?.pdu.content?.membership) ?? "leave") : "leave";
    }
    const ev: StoredEvent = userId ? { ...raw, viewerMembership: membership } : raw;
    if (userId && ev.pdu.type === M.ROOM.MEMBER && ev.pdu.state_key === userId) {
      out.push(ev);
      continue;
    }
    const hvId = ids[stateKey(M.ROOM.HISTORY_VISIBILITY, "")];
    const hv = hvId ? ((await hs.rooms.getEvent(hvId))?.pdu.content?.history_visibility ?? "shared") : "shared";
    if (hv === "world_readable") {
      out.push(ev);
      continue;
    }
    if (!userId) continue;
    if (membership === "join") {
      out.push(ev);
      continue;
    }
    if (hv === "invited" && membership === "invite") {
      out.push(ev);
      continue;
    }
    if (hv === "shared") {
      const history = await loadHistory();
      // Joined after the event, or joined now: the latter also covers events that arrive late from
      // a fork predating our join (their stream position is newer than the join).
      const latest = history.reduce<{ stream: number; membership: string } | null>((a, h) => (!a || h.stream > a.stream ? h : a), null);
      if (latest?.membership === "join" || history.some((h) => h.stream >= ev.stream && h.membership === "join")) {
        out.push(ev);
        continue;
      }
    }
  }
  return out;
}

/** Whether the user may view the room's current state / history at all (`world_readable` or member). */
export async function canPeek(hs: Homeserver, roomId: string, userId: string) {
  const state = await hs.rooms.currentState(roomId);
  const membership = membershipOf(state, userId);
  const hv = getState(state, M.ROOM.HISTORY_VISIBILITY)?.content?.history_visibility ?? "shared";
  return { joined: membership === "join", worldReadable: hv === "world_readable", membership };
}
