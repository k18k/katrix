import { M, stringOrUndefined } from "@katrix/shared";
import { checkAuth } from "#core/authrules.ts";
import { eventIdOf, roomVersionFeatures, splitStateKey, stateKey } from "#core/events.ts";
import type { RoomCaches } from "#core/rooms.cache.ts";
import { interestedUsers, storeEvent } from "#core/rooms.store.ts";
import type { StateBefore } from "#core/rooms.ts";
import { resolveState, type StateIds } from "#core/stateres.ts";
import type { Homeserver } from "#homeserver.ts";

/** How the rejection reason of an event starts when it was rejected against partial state (MSC3902): revisited below. */
export const PARTIAL_REJECTION = "Partial state: ";

/** The create event, also when the room's current state is not known yet (v12 joins). */
export async function findCreateEvent(hs: Homeserver, roomId: string) {
  const id = `$${roomId.slice(1)}`;
  return (await hs.rooms.getPdu(id)) ?? undefined;
}

/**
 * Finish a partial-state join (MSC3902): `fullBefore` is the complete state before our join
 * event. Recompute the state of the join and of every event received since, re-checking each
 * remote event against its now complete state (events wrongly accepted become rejected), then
 * rebuild the room's current state. Caller holds the room lock.
 * @internal Moved out of the room service (https://github.com/k18k/katrix/issues/131).
 */
export async function completePartialState(
  hs: Homeserver,
  caches: RoomCaches,
  partial: { roomId: string; version: string; joinEventId: string; fullBefore: StateIds; notified: Set<string> },
) {
  const { roomId, version, joinEventId, fullBefore, notified } = partial;
  const features = roomVersionFeatures(version);
  const join = await hs.rooms.getEvent(joinEventId);
  if (!join) return [];
  const createEvent = features.v12 ? await findCreateEvent(hs, roomId) : undefined;
  const writeSnapshot = (ids: StateIds) =>
    hs.streams.write(async (id) => {
      await hs.db.create("state_snapshots", { id, room_id: roomId, prev: null, depth: 0, state: ids });
      caches.snapshots.set(id, ids);
      caches.snapshotDepths.set(id, 0);
      return id;
    });
  const setSnapshot = async (eventId: string, snapshot: number) => {
    await hs.db.update("events", [{ field: "event_id", value: eventId }], { state_snapshot: snapshot });
    caches.events.delete(eventId);
  };

  const joinKey = stateKey(M.ROOM.MEMBER, join.pdu.state_key!);
  await setSnapshot(joinEventId, await writeSnapshot({ ...fullBefore, [joinKey]: joinEventId }));

  // Everything after the join, plus events rejected against the partial state, in DAG order.
  const later = (
    await hs.db.findMany("events", {
      where: [
        { field: "room_id", value: roomId },
        { field: "stream", operator: "gt", value: join.stream },
      ],
      sortBy: { field: "stream", direction: "asc" },
    })
  ).map((row) => ({ pdu: hs.rooms.rowToStored(row).pdu, stream: row.stream as number, rejected: false }));
  for (const row of await hs.db.findMany("outliers", { where: [{ field: "room_id", value: roomId }] })) {
    if (typeof row.rejected === "string" && row.rejected.startsWith(PARTIAL_REJECTION)) {
      later.push({
        pdu: row.json.room_id ? row.json : { ...row.json, room_id: roomId },
        stream: Number.MAX_SAFE_INTEGER,
        rejected: true,
      });
    }
  }
  later.sort((a, b) => (a.pdu.depth ?? 0) - (b.pdu.depth ?? 0) || a.stream - b.stream);
  const touched: string[] = [joinEventId];
  const reinstated: string[] = [];
  // Servers that were in the room at some point while our state was partial.
  const joinedServers = new Set<string>(hs.federation.serversInRoom(await hs.rooms.stateIdsToMap(fullBefore), false));
  for (const item of later) {
    const pdu = item.pdu;
    let before: StateBefore;
    try {
      before = await hs.rooms.stateBefore(roomId, version, (pdu.prev_events ?? []).map(eventIdOf), createEvent);
    } catch {
      continue; // Predecessors outside our knowledge (a gap): keep what we had.
    }
    const beforeMap = await hs.rooms.stateIdsToMap(before.ids);
    if (createEvent) beforeMap.set(stateKey(M.ROOM.CREATE, ""), createEvent);
    let allowed = true;
    let reason = "";
    if (!hs.isLocalUser(pdu.sender)) {
      try {
        checkAuth(pdu, beforeMap, version, {});
      } catch (err) {
        allowed = false;
        reason = (err as Error).message;
      }
    }
    if (item.rejected) {
      if (!allowed) continue;
      // Rejected against the partial state, but the full state allows it.
      caches.outliers.delete(pdu.event_id!);
      await storeEvent(hs, caches, { roomId, version, pdu, before, beforeMap, features, opts: { noFederate: true } });
      touched.push(pdu.event_id!);
      reinstated.push(pdu.event_id!);
      continue;
    }
    if (!allowed) {
      // Accepted on partial state, but not allowed by the full state: reject it.
      await hs.transaction(async (db) => {
        await db.delete("events", [{ field: "event_id", value: pdu.event_id }]);
        await db.delete("relations", [{ field: "event_id", value: pdu.event_id }]);
        await db.upsert("outliers", {
          event_id: pdu.event_id!,
          room_id: roomId,
          json: pdu,
          state_snapshot: null,
          rejected: `State before: ${reason}`,
          soft_failed: false,
        });
      });
      caches.events.delete(pdu.event_id!);
      caches.outliers.delete(pdu.event_id!);
      touched.push(pdu.event_id!);
      continue;
    }
    if (pdu.type === M.ROOM.MEMBER && pdu.content?.membership === "join")
      joinedServers.add(pdu.state_key!.slice(pdu.state_key!.indexOf(":") + 1));
    const isState = pdu.state_key !== undefined;
    const snapshot =
      !isState && before.snapshot !== null && before.snapshot !== 0
        ? before.snapshot
        : await writeSnapshot(isState ? { ...before.ids, [stateKey(pdu.type, pdu.state_key!)]: pdu.event_id! } : before.ids);
    await setSnapshot(pdu.event_id!, snapshot);
    touched.push(pdu.event_id!);
  }
  // A reinstated event that already has successors is not a forward extremity.
  if (reinstated.length) {
    const referenced = new Set(later.filter((i) => !i.rejected).flatMap((i) => (i.pdu.prev_events ?? []).map(eventIdOf)));
    const stale = reinstated.filter((id) => referenced.has(id));
    if (stale.length) {
      for (const id of stale)
        await hs.db.delete("forward_extremities", [
          { field: "room_id", value: roomId },
          { field: "event_id", value: id },
        ]);
      caches.extremities.delete(roomId);
    }
  }

  // Forward extremities may have pointed at events that are now rejected.
  const rejected = new Set<string>();
  for (const id of touched) if ((await hs.rooms.getOutlier(id))?.rejected) rejected.add(id);
  let extremities = await hs.rooms.extremities(roomId);
  if (extremities.some((id) => rejected.has(id))) {
    const replacement = new Set(extremities.filter((id) => !rejected.has(id)));
    for (const id of extremities.filter((x) => rejected.has(x))) {
      for (const prev of ((await hs.rooms.getOutlier(id))?.pdu.prev_events ?? []).map(eventIdOf)) {
        if (await hs.rooms.getEvent(prev)) replacement.add(prev);
      }
    }
    extremities = [...replacement];
    await hs.transaction(async (db) => {
      await db.delete("forward_extremities", [{ field: "room_id", value: roomId }]);
      for (const id of extremities) await db.upsert("forward_extremities", { room_id: roomId, event_id: id });
    });
    caches.extremities.set(roomId, extremities);
  }

  // Rebuild current state from the extremities.
  const sets: StateIds[] = [];
  for (const ext of extremities) {
    const snap = await hs.rooms.snapshotOf(ext);
    if (snap !== null) sets.push(await hs.rooms.snapshotIds(snap));
  }
  if (!sets.length) return [];
  const newIds = sets.length === 1 ? sets[0] : await resolveState(sets, version, (ids) => hs.rooms.getPdus(ids), createEvent);
  const oldIds = await hs.rooms.currentStateIds(roomId);
  const pdus = await hs.rooms.getPdus(Object.values(newIds));
  await hs.streams.write((stream) =>
    hs.transaction(async (db) => {
      for (const k of new Set([...Object.keys(oldIds), ...Object.keys(newIds)])) {
        if (oldIds[k] === newIds[k]) continue;
        const [type, sk] = splitStateKey(k);
        const where = [
          { field: "room_id", value: roomId },
          { field: "type", value: type },
          { field: "state_key", value: sk },
        ];
        if (!newIds[k]) {
          await db.delete("current_state", where);
          if (type === M.ROOM.MEMBER)
            await db.delete("memberships", [
              { field: "room_id", value: roomId },
              { field: "user_id", value: sk },
            ]);
          continue;
        }
        await db.upsert("current_state", { room_id: roomId, type, state_key: sk, event_id: newIds[k] });
        if (type === M.ROOM.MEMBER) {
          await db.upsert("memberships", {
            room_id: roomId,
            user_id: sk,
            membership: stringOrUndefined(pdus.get(newIds[k])?.content?.membership) ?? "leave",
            event_id: newIds[k],
            stream,
            forgotten: false,
          });
        }
      }
    }),
  );
  caches.state.delete(roomId);
  caches.sharing.clear();
  hs.rooms.invalidate({ rooms: [roomId], events: touched, sharing: true });
  // https://github.com/k18k/katrix/issues/50: local members whose membership
  // changed see it in their next sync; nothing else wakes them for it.
  const changedMembers = new Set<string>();
  for (const k of new Set([...Object.keys(oldIds), ...Object.keys(newIds)])) {
    const [type, userId] = splitStateKey(k);
    if (type === M.ROOM.MEMBER && oldIds[k] !== newIds[k] && hs.isLocalUser(userId)) changedMembers.add(userId);
  }
  if (changedMembers.size) hs.notifier.notify([...changedMembers, ...(await interestedUsers(hs, roomId))]);
  // Remote users we wrongly believed to be in the room are no longer tracked.
  for (const k of Object.keys(oldIds)) {
    const [type, userId] = splitStateKey(k);
    if (type !== M.ROOM.MEMBER || hs.isLocalUser(userId) || oldIds[k] === newIds[k]) continue;
    if (!(await hs.keys.isTracked(userId))) await hs.keys.dropRemoteCache(userId);
  }
  for (const s of hs.federation.serversInRoom(await hs.rooms.currentState(roomId), false)) joinedServers.add(s);
  // ... minus those we did send the room's traffic to: they missed nothing.
  return [...joinedServers].filter((s) => s !== hs.serverName && !notified.has(s));
}
