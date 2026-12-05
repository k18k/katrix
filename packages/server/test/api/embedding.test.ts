import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createHomeserver,
  getFetchHandler,
  getNodeHandler,
  MatrixError,
  memoryAdapter,
  postgresAdapter,
  postgresCluster,
  sqlAdapter,
  type Homeserver,
  type MediaAdapter,
  type Row,
  type SqlExecutor,
} from "#index.ts";

// What applications that embed the homeserver call on it, as one of them (Vatro, on 0.4.0) does: the exports, the
// methods of homeserver.auth, .admin, .rooms, .db and .streams, and their results. A change that breaks this file breaks
// those applications (https://github.com/k18k/katrix/issues/146); add to the API instead. The functions at the end replace what such an application did by hand.

const SESSION_TYPE = "app.example.session";
type Saved = { deviceId: string; accessToken: string; roomId?: string };

async function embedded() {
  const media = new Map<string, Uint8Array>();
  const mediaAdapter: MediaAdapter = {
    maxUploadSize: 10 * 1024 * 1024,
    put: async (id: string, data: Uint8Array) => void media.set(id, data),
    get: async (id: string) => media.get(id) ?? null,
    delete: async (id: string) => void media.delete(id),
  };
  const hs: Homeserver = createHomeserver({
    homeserver: "localhost",
    publicBaseUrl: "http://localhost",
    databaseAdapter: memoryAdapter(),
    cluster: undefined,
    mediaAdapter,
    userAuthAdapter: {
      registrationEnabled: false,
      passwordLoginEnabled: false,
      checkPassword: async ({ userId, password }: { userId: string; password: string }) => userId === password,
    },
    sso: {
      providers: [
        { id: "app", name: "App", issuer: "http://localhost/api/auth", clientId: "client", scopes: ["openid"], allowRegistration: false },
      ],
      clientAllowlist: ["https://app.element.io/"],
    },
    federation: { enabled: false },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  await hs.ready;
  return hs;
}

test("the exports an embedding application imports exist", () => {
  for (const fn of [createHomeserver, getNodeHandler, getFetchHandler, postgresAdapter, postgresCluster, sqlAdapter])
    assert.equal(typeof fn, "function");
  // An executor written against the package's types, as for an embedded Postgres.
  const run = (query: (sql: string, params: unknown[]) => Promise<{ rows: Row[]; count: number }>) =>
    ({
      query: async (sql: string, params: unknown[]) => (await query(sql, params)).rows,
      execute: async (sql: string, params: unknown[]) => (await query(sql, params)).count,
    }) satisfies SqlExecutor;
  const executor = run(async () => ({ rows: [], count: 0 }));
  assert.equal(
    typeof sqlAdapter({ dialect: "postgres", tablePrefix: "matrix_", executor, transaction: (fn) => fn(executor) }).findOne,
    "function",
  );
});

test("accounts, sessions and login tokens", async () => {
  const hs = await embedded();
  try {
    assert.equal(await hs.admin.getUser("@support:localhost"), null);
    await hs.admin.createUser("support", { admin: true, displayname: "Support" });
    assert.equal((await hs.admin.getUser("@support:localhost"))?.displayname, "Support");
    assert.equal((await hs.admin.listUsers()).users.length, 1);

    const session = await hs.auth.createSession("@support:localhost", { displayName: "App" });
    assert.equal(typeof session.access_token, "string");
    assert.equal(typeof session.device_id, "string");
    const { userId, isAdmin }: { userId: string; isAdmin: boolean } = await hs.auth.authenticate(session.access_token, null);
    assert.deepEqual({ userId, isAdmin }, { userId: "@support:localhost", isAdmin: true });

    const loginToken = await hs.auth.createLoginToken("@support:localhost");
    assert.equal(await hs.auth.consumeLoginToken(loginToken), "@support:localhost");

    await hs.auth.deleteAllDevices("@support:localhost");
    await assert.rejects(
      hs.auth.authenticate(session.access_token, null),
      (e) => e instanceof MatrixError && e.errcode === "M_UNKNOWN_TOKEN",
    );
    await hs.admin.setLocked("@support:localhost", true);
  } finally {
    await hs.close();
  }
});

test("rooms: create, invite, join, membership, send, and the event listener", async () => {
  const hs = await embedded();
  try {
    await hs.admin.createUser("member", {});
    await hs.admin.createUser("support", {});
    await hs.admin.createUser("bot", {});
    const seen: { type: string; sender: string; room_id: string; content: Record<string, unknown> }[] = [];
    hs.on("event", (event: (typeof seen)[number]) => seen.push(event));

    const { room_id: roomId } = await hs.rooms.createRoom("@member:localhost", {
      preset: "private_chat",
      is_direct: true,
      name: "#1 · subject",
      topic: "topic",
      invite: ["@support:localhost"],
    });
    assert.equal(await hs.rooms.membership(roomId, "@support:localhost"), "invite");
    await hs.rooms.join("@support:localhost", roomId);
    assert.equal(await hs.rooms.membership(roomId, "@support:localhost"), "join");
    // (room, sender, invited user)
    await hs.rooms.invite(roomId, "@support:localhost", "@bot:localhost");
    assert.equal(await hs.rooms.membership(roomId, "@bot:localhost"), "invite");
    await hs.rooms.join("@bot:localhost", roomId);

    await hs.rooms.sendEvent(roomId, "@member:localhost", { type: "m.room.message", content: { msgtype: "m.text", body: "hello" } });
    const message = seen.find((e) => e.type === "m.room.message");
    assert.deepEqual(
      { sender: message?.sender, room: message?.room_id, body: message?.content.body },
      { sender: "@member:localhost", room: roomId, body: "hello" },
    );
  } finally {
    await hs.close();
  }
});

test("the client API through the fetch handler, as a bot uses it", async () => {
  const hs = await embedded();
  try {
    await hs.admin.createUser("bot", {});
    const { access_token: token } = await hs.auth.createSession("@bot:localhost", { displayName: "Bot" });
    const { room_id: roomId } = await hs.rooms.createRoom("@bot:localhost", { preset: "private_chat" });
    const local = getFetchHandler(hs);
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await local(
        new Request(`http://localhost${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
    const room = encodeURIComponent(roomId);
    const sent = await call("PUT", `/_matrix/client/v3/rooms/${room}/send/m.room.message/txn1`, { msgtype: "m.text", body: "hi" });
    assert.equal(typeof sent.json.event_id, "string");
    assert.equal(
      (
        await call("PUT", `/_matrix/client/v3/rooms/${room}/typing/${encodeURIComponent("@bot:localhost")}`, {
          typing: true,
          timeout: 1000,
        })
      ).status,
      200,
    );
    const messages = await call("GET", `/_matrix/client/v3/rooms/${room}/messages?dir=b&limit=12`);
    assert.ok(Array.isArray(messages.json.chunk));
    const data = await call(
      "PUT",
      `/_matrix/client/v3/user/${encodeURIComponent("@bot:localhost")}/rooms/${room}/account_data/app.example.ticket`,
      { number: 1 },
    );
    assert.equal(data.status, 200);
  } finally {
    await hs.close();
  }
});

test("rows written and read through homeserver.db and homeserver.streams", async () => {
  const hs = await embedded();
  try {
    await hs.admin.createUser("member", {});
    const content: Saved = { deviceId: "DEV", accessToken: "token" };
    await hs.streams.write((stream: number) =>
      hs.db.upsert("account_data", { user_id: "@member:localhost", room_id: "", type: SESSION_TYPE, content, stream }),
    );
    const row = await hs.db.findOne("account_data", [
      { field: "user_id", value: "@member:localhost" },
      { field: "room_id", value: "" },
      { field: "type", value: SESSION_TYPE },
    ]);
    assert.deepEqual(row?.content as Saved | undefined, content);
    const rows = await hs.db.findMany("account_data", { where: [{ field: "type", value: SESSION_TYPE }] });
    assert.deepEqual(
      rows.map((r) => r.user_id),
      ["@member:localhost"],
    );
    await hs.db.upsert("sso_identities", { idp_id: "app", subject: "person-1", user_id: "@member:localhost" });
    assert.equal((await hs.db.findOne("sso_identities", [{ field: "subject", value: "person-1" }]))?.user_id, "@member:localhost");
  } finally {
    await hs.close();
  }
});

test("functions for what applications did by hand: account data, SSO links, removing a password", async () => {
  const hs = await embedded();
  try {
    await hs.admin.createUser("member", { password: "secret" });
    const userId = "@member:localhost";

    assert.equal(await hs.admin.getAccountData({ userId, type: SESSION_TYPE }), null);
    await hs.admin.setAccountData({ userId, type: SESSION_TYPE, content: { deviceId: "DEV" } });
    assert.deepEqual(await hs.admin.getAccountData({ userId, type: SESSION_TYPE }), { deviceId: "DEV" });
    await hs.admin.setAccountData({ userId, roomId: "!room:localhost", type: SESSION_TYPE, content: { ticket: 1 } });
    assert.deepEqual(await hs.admin.getAccountData({ userId, roomId: "!room:localhost", type: SESSION_TYPE }), { ticket: 1 });

    await hs.admin.linkSsoIdentity({ providerId: "app", subject: "person-1", userId });
    assert.equal((await hs.db.findOne("sso_identities", [{ field: "subject", value: "person-1" }]))?.user_id, userId);
    await assert.rejects(hs.admin.linkSsoIdentity({ providerId: "app", subject: "person-2", userId: "@nobody:localhost" }), MatrixError);

    const session = await hs.auth.createSession(userId, {});
    // Of calls made at once, one removes the password and signs the devices out.
    const removed = await Promise.all([hs.admin.removePassword({ userId }), hs.admin.removePassword({ userId })]);
    assert.deepEqual(removed.toSorted(), [false, true]);
    await assert.rejects(hs.auth.authenticate(session.access_token, null), MatrixError);
    assert.equal((await hs.db.findOne("users", [{ field: "user_id", value: userId }]))?.password_hash, null);
    assert.equal(await hs.admin.removePassword({ userId }), false);
  } finally {
    await hs.close();
  }
});
