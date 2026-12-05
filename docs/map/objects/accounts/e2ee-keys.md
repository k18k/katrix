---
type: object
cluster: accounts
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/core/keys.ts
description: key upload, query and claim, device-list changes
---

# Device keys and cross-signing (server side)

`KeyService` (`hs.keys`): stores the public keys devices upload, answers key queries and one-time key claims for local and remote users, and records whose device list changed.

## Why this shape

The server never sees a private key; its job is to hand out the right public keys and to tell clients when a device list changed, because a client that misses a change keeps encrypting for the wrong set of devices. Keys are checked in full where they arrive (upload, or a response from another server), so what is handed on has the spec's shape.

## Shape

- `upload(userId, deviceId, body)` stores device keys, one-time keys and fallback keys; `uploadCrossSigning` and `uploadSignatures` the cross-signing keys and signatures.
- `query` answers from local tables and, for remote users, from a cache that `markRemoteStale` invalidates; `claim` hands out a one-time key once, or the fallback key.
- `markDeviceListChanged(userId)` writes a row with a stream position and wakes the users sharing a room; `changesSince` is what `/sync` and `/keys/changes` read.
- A remote user's cached devices are kept only while tracked (`isTracked`: a local user shares a room with them), else dropped.
- `onPartialStateComplete` turns device updates received for a partial-state room into changes once its members are known.

Citations: `packages/server/src/core/keys.ts:23`, `packages/server/src/core/keys.ts:36`, `packages/server/src/core/keys.ts:45`, `packages/server/src/core/keys.ts:53`, `packages/server/src/core/keys.ts:141`, `packages/server/src/core/keys.ts:219`, `packages/server/src/core/keys.ts:238`, `packages/server/src/core/keys.ts:293`, `packages/server/src/core/keys.ts:372`

## Connected to

- **owns:** tables `device_keys`, `one_time_keys`, `fallback_keys`, `cross_signing_keys`, `key_signatures`, `device_list_changes`, `remote_devices`, `remote_device_lists`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [federation service](../federation/federation-service.md) for remote queries and device-list EDUs; [/sync](../sync/sync-v3.md) for `device_lists` and key counts; [partial state](../rooms/partial-state.md)
- **looks-like-but-is-not:** the client's [E2EE engine](../client/e2ee-engine.md), which holds the private keys; and key backup (`api/backup.ts`), which stores encrypted room keys

## If you change this

- **Hits:** encryption between every pair of clients: a missed device-list change or a one-time key handed out twice breaks decryption. The key types are in `@katrix/shared` and checked by `isDeviceKeys` and the other guards.
- **Does not hit:** room events: the server cannot read encrypted content either way.

## Surfaces

| Surface | Role |
|---|---|
| `/keys/upload`, `/keys/query`, `/keys/claim`, `/keys/changes` | the HTTP routes |
| `storeEvent` | marks lists changed when membership changes |
| other servers | query and claim over federation |

## See

- Source: `packages/server/src/core/keys.ts`
