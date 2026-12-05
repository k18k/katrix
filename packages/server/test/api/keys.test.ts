import { test } from "node:test";
import assert from "node:assert/strict";
import { testServer } from "../helpers.ts";

// https://github.com/k18k/katrix/issues/145: keys were stored after a check of a few fields only, and handed to other
// clients and servers as the spec's key objects.

const UPLOAD = "/_matrix/client/v3/keys/upload";

async function aliceDevice() {
  const t = await testServer();
  const token = await t.user("alice");
  const whoami = await t.call("GET", "/_matrix/client/v3/account/whoami", { token });
  const deviceKeys = {
    user_id: "@alice:localhost",
    device_id: whoami.json.device_id as string,
    algorithms: ["m.olm.v1.curve25519-aes-sha2"],
    keys: { [`curve25519:${whoami.json.device_id}`]: "key" },
    signatures: { "@alice:localhost": { [`ed25519:${whoami.json.device_id}`]: "signature" } },
  };
  return { t, token, deviceKeys };
}

test("device keys are stored only with the fields of the spec", async () => {
  const { t, token, deviceKeys } = await aliceDevice();
  try {
    for (const broken of [
      { ...deviceKeys, algorithms: [1] },
      { ...deviceKeys, keys: { curve25519: { nested: true } } },
      { ...deviceKeys, signatures: { "@alice:localhost": "signature" } },
    ]) {
      const res = await t.call("POST", UPLOAD, { token, body: { device_keys: broken } });
      assert.equal(res.status, 400);
      assert.equal(res.json.errcode, "M_BAD_JSON");
    }
    assert.equal((await t.call("POST", UPLOAD, { token, body: { device_keys: deviceKeys } })).status, 200);
    const query = await t.call("POST", "/_matrix/client/v3/keys/query", { token, body: { device_keys: { "@alice:localhost": [] } } });
    assert.deepEqual(query.json.device_keys["@alice:localhost"][deviceKeys.device_id].keys, deviceKeys.keys);
  } finally {
    await t.close();
  }
});

test("one-time and fallback keys are a key or a signed key", async () => {
  const { t, token } = await aliceDevice();
  try {
    const signed = { key: "key", signatures: { "@alice:localhost": { "ed25519:DEV": "signature" } } };
    for (const body of [
      { one_time_keys: { "signed_curve25519:AAAA": { signatures: signed.signatures } } },
      { one_time_keys: { "curve25519:AAAA": 5 } },
      { fallback_keys: { "signed_curve25519:AAAA": { key: 5, signatures: signed.signatures } } },
    ]) {
      const res = await t.call("POST", UPLOAD, { token, body });
      assert.equal(res.status, 400);
      assert.equal(res.json.errcode, "M_BAD_JSON");
    }
    const ok = await t.call("POST", UPLOAD, {
      token,
      body: {
        one_time_keys: { "signed_curve25519:AAAA": signed, "curve25519:BBBB": "key" },
        fallback_keys: { "signed_curve25519:CCCC": signed },
      },
    });
    assert.deepEqual(ok.json.one_time_key_counts, { signed_curve25519: 1, curve25519: 1 });
  } finally {
    await t.close();
  }
});

test("a cross-signing key without its usage is refused", async () => {
  const { t } = await aliceDevice();
  try {
    const master = { user_id: "@alice:localhost", usage: ["master"], keys: { "ed25519:public": "public" } };
    await assert.rejects(
      t.hs.keys.uploadCrossSigning("@alice:localhost", { master_key: { ...master, usage: undefined } }),
      /Invalid master_key/,
    );
    await assert.rejects(t.hs.keys.uploadCrossSigning("@alice:localhost", { master_key: { ...master, user_id: "@bob:localhost" } }));
    await t.hs.keys.uploadCrossSigning("@alice:localhost", { master_key: master });
  } finally {
    await t.close();
  }
});

test("a to-device message that is not an object is not delivered", async () => {
  const { t, token, deviceKeys } = await aliceDevice();
  try {
    const sent = await t.call("PUT", "/_matrix/client/v3/sendToDevice/m.test/txn1", {
      token,
      body: { messages: { "@alice:localhost": { [deviceKeys.device_id]: "not an object" } } },
    });
    assert.equal(sent.status, 200);
    await t.call("PUT", "/_matrix/client/v3/sendToDevice/m.test/txn2", {
      token,
      body: { messages: { "@alice:localhost": { [deviceKeys.device_id]: { ok: true } } } },
    });
    const sync = await t.call("GET", "/_matrix/client/v3/sync", { token });
    assert.deepEqual(
      sync.json.to_device.events.map((e: { content: unknown }) => e.content),
      [{ ok: true }],
    );
  } finally {
    await t.close();
  }
});
