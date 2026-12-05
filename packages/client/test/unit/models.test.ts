import { test } from "node:test";
import assert from "node:assert/strict";
import { MatrixEvent } from "../../src/models/event.ts";
import { Room } from "../../src/models/room.ts";
import type { ClientEvent } from "@katrix/shared";
import { parseV3 } from "../../src/sync/v3.ts";

const ME = "@me:x";
const member = (userId: string, membership: string, displayname?: string): ClientEvent => ({
  type: "m.room.member",
  state_key: userId,
  sender: userId,
  event_id: `$m-${userId}-${membership}`,
  content: { membership, ...(displayname ? { displayname } : {}) } as never,
});

function room(events: ClientEvent[], summary?: Room["summary"]) {
  const r = new Room("!r:x", ME, "join");
  for (const e of events) r.state.setRaw(e);
  if (summary) r.summary = summary;
  return r;
}

test("room names follow the spec's order: name, alias, heroes, empty", () => {
  assert.equal(
    room([
      { type: "m.room.name", state_key: "", content: { name: "Team" } },
      { type: "m.room.canonical_alias", state_key: "", content: { alias: "#t:x" } },
    ]).name(),
    "Team",
  );
  assert.equal(room([{ type: "m.room.canonical_alias", state_key: "", content: { alias: "#t:x" } }]).name(), "#t:x");
  assert.equal(room([member(ME, "join"), member("@a:x", "join", "Alice")]).name(), "Alice");
  assert.equal(room([member(ME, "join"), member("@a:x", "join", "Alice"), member("@b:x", "invite", "Bob")]).name(), "Alice and Bob");
  assert.equal(
    room([member(ME, "join"), member("@a:x", "join", "Alice")], { heroes: ["@a:x"], joinedMemberCount: 5, invitedMemberCount: 0 }).name(),
    "Alice and 3 others",
  );
  assert.equal(room([member(ME, "join"), member("@a:x", "leave", "Alice")]).name(), "Empty Room (was Alice)");
  assert.equal(room([member(ME, "join")]).name(), "Empty Room");
});

test("member names are disambiguated when shared or when they look like a user ID", () => {
  const r = room([
    member("@a:x", "join", "Sam"),
    member("@b:x", "join", "Sam"),
    member("@c:x", "join", "@a:x"),
    member("@d:x", "join"),
    member("@e:x", "leave", "Sam"),
  ]);
  const names = Object.fromEntries(r.state.members().map((m) => [m.userId, m.name]));
  assert.equal(names["@a:x"], "Sam (@a:x)");
  assert.equal(names["@b:x"], "Sam (@b:x)");
  assert.equal(names["@c:x"], "@a:x (@c:x)");
  assert.equal(names["@d:x"], "@d:x");
});

test("power levels: defaults without the event, users and events from it", () => {
  const create: ClientEvent = { type: "m.room.create", state_key: "", sender: "@creator:x", content: { room_version: "10" } };
  const r = room([create]);
  assert.equal(r.state.powerLevel("@creator:x"), 100);
  assert.equal(r.state.powerLevel("@other:x"), 0);
  r.state.setRaw({
    type: "m.room.power_levels",
    state_key: "",
    content: { users: { "@mod:x": 50 }, users_default: 10, events: { "m.room.name": 50 }, state_default: 60, events_default: 5 },
  });
  assert.equal(r.state.powerLevel("@mod:x"), 50);
  assert.equal(r.state.powerLevel("@other:x"), 10);
  assert.ok(r.state.maySend("@mod:x", "m.room.name", true));
  assert.ok(!r.state.maySend("@mod:x", "m.room.topic", true));
  assert.ok(r.state.maySend("@other:x", "m.room.message", false));
  const v12 = room([{ ...create, content: { room_version: "12" } }]);
  assert.equal(v12.state.powerLevel("@creator:x"), Infinity);
});

test("encryption targets include invited members unless history is for joined members only", () => {
  const r = room([member("@a:x", "join"), member("@b:x", "invite"), member("@c:x", "leave"), member("@d:x", "ban")]);
  assert.deepEqual(r.encryptionTargets().sort(), ["@a:x", "@b:x"]);
  r.state.setRaw({ type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" } });
  assert.deepEqual(r.encryptionTargets(), ["@a:x"]);
});

test("typed events narrow their content; redaction keeps only the allowed keys", () => {
  const e = new MatrixEvent({
    type: "m.room.member",
    state_key: "@a:x",
    content: { membership: "join", displayname: "A", avatar_url: "mxc://x/y" } as never,
  });
  if (e.is("m.room.member")) assert.equal(e.content.membership, "join");
  else assert.fail();
  e.applyRedaction({ type: "m.room.redaction", event_id: "$r", content: {} });
  assert.deepEqual(e.content, { membership: "join" });
  assert.ok(e.isRedacted());
  const msg = new MatrixEvent({ type: "m.room.message", content: { msgtype: "m.text", body: "secret" } });
  msg.applyRedaction({ type: "m.room.redaction", event_id: "$r2", content: {} });
  assert.deepEqual(msg.content, {});
});

test("timeline: dedup by event ID, cap with dropped back token, gap reset", () => {
  const r = new Room("!r:x", ME, "join", { maxTimelineEvents: 3 });
  const ev = (i: number) => new MatrixEvent({ type: "m.room.message", event_id: `$${i}`, content: { msgtype: "m.text", body: `${i}` } });
  r.timeline.backToken = "t0";
  assert.equal(r.timeline.append([ev(1), ev(2), ev(1)]).length, 2);
  r.timeline.append([ev(3), ev(4)]);
  assert.deepEqual(
    r.timeline.events.map((e) => e.eventId),
    ["$2", "$3", "$4"],
  );
  assert.equal(r.timeline.backToken, undefined, "dropped events: the old token no longer fits");
  r.timeline.reset("t9");
  assert.equal(r.timeline.events.length, 0);
  r.timeline.prepend([ev(8), ev(7)], undefined);
  assert.deepEqual(
    r.timeline.events.map((e) => e.eventId),
    ["$7", "$8"],
  );
  assert.ok(r.timeline.atStart);
});

test("/sync v3 responses are parsed defensively", () => {
  const res = parseV3(
    {
      next_batch: "s2",
      rooms: {
        join: {
          "!a:x": {
            timeline: { events: [{ type: "m.room.message", content: {} }, "junk", null], limited: true, prev_batch: "p" },
            state: { events: [member("@a:x", "join")] },
            summary: { "m.heroes": ["@a:x"], "m.joined_member_count": 2 },
          },
        },
        invite: { "!b:x": { invite_state: { events: [{ type: "m.room.name", state_key: "", content: { name: "B" }, sender: "@b:x" }] } } },
        leave: { "!c:x": {} },
      },
      to_device: { events: [{ type: "m.room.encrypted", sender: "@b:x", content: {} }] },
      device_lists: { changed: ["@b:x"] },
      device_one_time_keys_count: { signed_curve25519: 3 },
    },
    false,
  );
  assert.equal(res.nextBatch, "s2");
  assert.equal(res.rooms.join["!a:x"].timeline.events.length, 1);
  assert.equal(res.rooms.join["!a:x"].timeline.limited, true);
  assert.equal(res.rooms.join["!a:x"].summary?.joinedMemberCount, 2);
  assert.equal(res.rooms.invite["!b:x"].strippedState.length, 1);
  assert.deepEqual(res.rooms.leave["!c:x"].timeline.events, []);
  assert.deepEqual(res.deviceLists, { changed: ["@b:x"], left: [] });
  assert.equal(res.unusedFallbackKeyTypes, undefined, "absent means: not reported");
  assert.throws(() => parseV3({}, false), /next_batch/);
});

test("relations: bundled edits, edit validity, one reaction per sender and key", () => {
  const room = new Room("!r:x", "@me:x", "join");
  const ev = (id: string, sender: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    new MatrixEvent({
      type: "m.room.message",
      event_id: id,
      sender,
      room_id: "!r:x",
      origin_server_ts: Number(id.slice(2)),
      content,
      ...extra,
    } as never);
  const edit = (id: string, sender: string, target: string, text: string) =>
    ev(id, sender, { body: `* ${text}`, "m.new_content": { body: text }, "m.relates_to": { rel_type: "m.replace", event_id: target } });

  // The server bundled the newest edit with the original (v1.7).
  const original = ev(
    "$a1",
    "@al:x",
    { msgtype: "m.text", body: "v1" },
    {
      unsigned: { "m.relations": { "m.replace": edit("$a5", "@al:x", "$a1", "v3").wire } },
    },
  );
  room.timeline.append([original]);
  room.applyRelations(original);
  assert.equal((original.latestContent as { body: string }).body, "v3");

  // An older edit that arrives later does not win; a newer one does; others' edits never count.
  for (const e of [edit("$a3", "@al:x", "$a1", "v2"), edit("$a9", "@mallory:x", "$a1", "evil")]) room.applyRelations(e);
  assert.equal((original.latestContent as { body: string }).body, "v3");
  room.applyRelations(edit("$a7", "@al:x", "$a1", "v4"));
  assert.equal((original.latestContent as { body: string }).body, "v4");
  // An edit of a state event, or of an edit, is ignored.
  const state = ev("$s1", "@al:x", { name: "n" }, { state_key: "" });
  room.timeline.append([state]);
  room.applyRelations(edit("$s2", "@al:x", "$s1", "x"));
  assert.equal(state.isEdited(), false);

  const react = (id: string, sender: string, key: string) =>
    new MatrixEvent({
      type: "m.reaction",
      event_id: id,
      sender,
      room_id: "!r:x",
      content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$a1", key } },
    });
  for (const r of [react("$r1", "@al:x", "👍"), react("$r2", "@al:x", "👍"), react("$r3", "@me:x", "👍")]) room.applyRelations(r);
  assert.deepEqual(room.reactions("$a1"), [{ key: "👍", count: 2, senders: ["@al:x", "@me:x"], myEventId: "$r3" }]);
});

test("threads: the latest reply is the last in the timeline, also when timestamps tie (#154)", () => {
  const room = new Room("!r:x", ME, "join");
  const reply = (id: string, text: string) =>
    new MatrixEvent({
      type: "m.room.message",
      event_id: id,
      sender: "@al:x",
      room_id: "!r:x",
      origin_server_ts: 1000,
      content: { msgtype: "m.text", body: text, "m.relates_to": { rel_type: "m.thread", event_id: "$root" } },
    });
  // The first reply has the larger event ID: by timestamp and ID it would be the newer one.
  const replies = [reply("$z", "first"), reply("$a", "second")];
  room.timeline.append(replies);
  for (const e of replies) room.applyRelations(e);
  const summary = room.threadSummary("$root");
  assert.equal(summary?.count, 2);
  assert.equal(summary?.latestEvent?.eventId, "$a");
});

test("parseV3: state_after (use_state_after) replaces state and is applied after the timeline", () => {
  const res = parseV3(
    {
      next_batch: "s2",
      rooms: {
        join: {
          "!r:x": {
            state_after: { events: [{ type: "m.room.name", state_key: "", content: { name: "after" }, sender: "@a:x", event_id: "$2" }] },
            timeline: { events: [], limited: false },
            unread_thread_notifications: { $root: { notification_count: 2, highlight_count: 1 } },
          },
        },
      },
    },
    false,
  );
  const room = res.rooms.join["!r:x"];
  assert.equal(room.stateAfter, true);
  assert.equal(room.state[0].content.name, "after");
  assert.deepEqual(room.unreadThreadNotifications, { $root: { notification_count: 2, highlight_count: 1 } });
  const old = parseV3({ next_batch: "s3", rooms: { join: { "!r:x": { state: { events: [] }, timeline: { events: [] } } } } }, false);
  assert.equal(old.rooms.join["!r:x"].stateAfter, false, "servers without use_state_after");
});
