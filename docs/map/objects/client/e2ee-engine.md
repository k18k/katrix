---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/client/src/e2ee/engine.ts
description: Olm and Megolm, device tracking, key sharing, verification and backup, behind one object
---

# E2EE engine

`E2EEEngine`: everything end-to-end encryption needs, used by the client at fixed points of a sync round.

## Why this shape

Key material must be stored in the same transaction as the sync token that delivered it: a to-device message is delivered once, so a crash between the two would lose a room key for good. That is why the engine works inside the client's transaction (`processSync(tx, sync)`) and does its network work afterwards (`afterSync`).

## Shape

- `init()` loads or creates the device's account and uploads keys; `maintainKeys` keeps one-time and fallback keys topped up.
- `processSync(tx, sync)` decrypts to-device messages and stores sessions; `afterSync` shares keys, answers key requests and repairs broken sessions.
- `encryptRoomEvent` and `decryptRoomEvent` for room events; `keyMissing` requests a key.
- The protocol itself (Olm, Megolm ratchets) is in `protocol/`, on `@noble/*` primitives.

Citations: `packages/client/src/e2ee/engine.ts:65`, `packages/client/src/e2ee/engine.ts:227`, `packages/client/src/e2ee/engine.ts:249`, `packages/client/src/e2ee/engine.ts:291`, `packages/client/src/e2ee/engine.ts:344`, `packages/client/src/e2ee/engine.ts:395`, `packages/client/src/e2ee/engine.ts:400`

## Connected to

- **owns:** the crypto store (accounts, sessions, device lists)
- **owned-by:** [MatrixClient](matrix-client.md)
- **joins:** [store](client-store.md)
- **looks-like-but-is-not:** the server's key service (`core/keys.ts`), which stores public keys and never sees a private one

## If you change this

- **Hits:** interoperability with other clients: `test/crypto/interop-vodozemac.test.ts` and the Rust crypto interop test check it; a change to stored formats must still read existing stores.
- **Does not hit:** unencrypted rooms.

## Surfaces

| Surface | Role |
|---|---|
| `MatrixClient` | at start and in every sync round |
| verification, backup, cross-signing modules in `e2ee/` | built on it |

## See

- Source: `packages/client/src/e2ee/engine.ts`
