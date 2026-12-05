---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/client/src/client.ts
description: the client SDK's entry object: sync loop, rooms, request methods
---

# MatrixClient

`MatrixClient`: holds the session, runs the sync loop, keeps the rooms, and offers the request methods (`sendText`, `joinRoom`, ...) and the feature namespaces (`account`, `media`, `push`, ...).

## Why this shape

One object so an application has one thing to start, stop and listen to. Each sync round is applied in one storage transaction and its events are emitted only after the commit, so an application never sees state that a crash would lose.

## Shape

- `start()` loads rooms from the store, initialises E2EE and starts `syncLoop`; `stop()` aborts it; `waitForPrepared()` resolves after the first round.
- `processSync(result)`: in one transaction, E2EE processes to-device messages, account data is stored, `RoomSync.apply` updates rooms, the token is saved; then events are emitted and encrypted events decrypted.
- `sendMessage` and the other request methods are public on the class; the newer features are namespaces (`client.account`, `client.media`).
- The transport is replaceable (`SyncTransport`); `SyncV3Transport` is the default.

Citations: `packages/client/src/client.ts:126`, `packages/client/src/client.ts:292`, `packages/client/src/client.ts:348`, `packages/client/src/client.ts:393`, `packages/client/src/client.ts:1169`, `packages/client/src/sync/v3.ts:39`

## Connected to

- **owns:** [RoomSync](room-sync.md), the [E2EE engine](e2ee-engine.md), the [store](client-store.md), the [HTTP API](http-api.md)
- **owned-by:** the application
- **joins:** [client endpoints](../shared/client-endpoints.md)
- **looks-like-but-is-not:** the server's `Homeserver`: the client never imports the server, only `@katrix/shared`

## If you change this

- **Hits:** a renamed or moved public method breaks every application (that is why the rest of issue #131 is an API decision); a change to the order inside `processSync` changes what applications observe on each event.
- **Does not hit:** the server.

## Surfaces

| Surface | Role |
|---|---|
| applications | create, start and listen |
| `test/integration` | runs it against an in-memory homeserver |

## See

- Source: `packages/client/src/client.ts`
