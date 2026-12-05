import { test } from "node:test";
import assert from "node:assert/strict";
import { testServer } from "../helpers.ts";

// PoC: /sync from per-user inboxes (core/inbox.ts).

test("inbox: messages, state for a first sync, unread counts, and a member who joins later", async () => {
  const t = await testServer({ inbox: true });
  try {
    const alice = await t.user("alice");
    const bob = await t.user("bob");
    const carol = await t.user("carol");
    const created = await t.call("POST", "/_matrix/client/v3/createRoom", { token: alice, body: { preset: "public_chat", name: "Inbox" } });
    const roomId: string = created.json.room_id;
    const room = encodeURIComponent(roomId);
    await t.call("POST", `/_matrix/client/v3/join/${room}`, { token: bob, body: {} });
    let txn = 0;
    const send = async (token: string, body: string) =>
      (await t.call("PUT", `/_matrix/client/v3/rooms/${room}/send/m.room.message/t${txn++}`, { token, body: { msgtype: "m.text", body } }))
        .json.event_id as string;
    const sync = async (token: string, since?: string) =>
      (await t.call("GET", `/_matrix/client/v3/sync${since ? `?since=${encodeURIComponent(since)}` : ""}`, { token })).json;
    const bodies = (res: { rooms?: { join?: Record<string, { timeline: { events: { type: string; content: { body?: string } }[] } }> } }) =>
      (res.rooms?.join?.[roomId]?.timeline.events ?? []).filter((e) => e.type === "m.room.message").map((e) => e.content.body);

    await send(alice, "one");
    const first = await sync(bob);
    assert.deepEqual(bodies(first), ["one"]);
    const state = first.rooms.join[roomId].state.events.concat(first.rooms.join[roomId].timeline.events) as {
      type: string;
      state_key?: string;
    }[];
    assert.ok(state.some((e) => e.type === "m.room.name"));
    assert.ok(state.some((e) => e.type === "m.room.member" && e.state_key === "@alice:localhost"));

    await send(alice, "two");
    const last = await send(alice, "three");
    const second = await sync(bob, first.next_batch);
    assert.deepEqual(bodies(second), ["two", "three"]);
    assert.equal(second.rooms.join[roomId].unread_notifications.notification_count, 3);
    assert.deepEqual((await sync(bob, second.next_batch)).rooms, {}, "nothing new: no rooms");

    await t.call("POST", `/_matrix/client/v3/rooms/${room}/receipt/m.read/${encodeURIComponent(last)}`, { token: bob, body: {} });
    await send(alice, "four");
    const third = await sync(bob, second.next_batch);
    assert.deepEqual(bodies(third), ["four"]);
    assert.equal(third.rooms.join[roomId].unread_notifications.notification_count, 1);

    // Carol was not in the room: she gets nothing sent before she joined, and the state when she does.
    await t.call("POST", `/_matrix/client/v3/join/${room}`, { token: carol, body: {} });
    await send(bob, "five");
    const hers = await sync(carol);
    assert.deepEqual(bodies(hers), ["five"]);
    assert.ok((hers.rooms.join[roomId].state.events as { type: string }[]).some((e) => e.type === "m.room.name"));
    // Alice sees her own messages and Carol's join.
    const alices = await sync(alice);
    assert.ok(bodies(alices).includes("five"));
  } finally {
    await t.close();
  }
});
