---
type: process
status: verified
verified: 2026-12-05, main at db89d33
description: the client applies one sync response: store first, then tell the application
consumes: [../objects/client/room-model.md]
produces: [../objects/client/room-model.md]
---

# A sync round in the client

The client turns one sync response into stored state and events for the application.

## Input → Movement → Output

Input: a parsed sync response. Movement: one storage transaction takes the keys, account data, rooms and the new token; after it commits, events are emitted and encrypted events decrypted. Output: updated `Room` objects, emitted events, the next token.

## Why this shape

A to-device message is delivered once. If the token were saved without the keys that came with it, a crash would lose those keys for good; if events were emitted before the commit, the application could act on state that a crash undoes.

## Steps

1. `syncLoop` asks the transport for the next response. `packages/client/src/client.ts:348`
2. `processSync` opens a transaction; the E2EE engine processes to-device messages in it. `packages/client/src/client.ts:393`, `packages/client/src/e2ee/engine.ts:291`
3. `RoomSync.apply` updates rooms, timelines, state and relations, and the token is saved. `packages/client/src/sync/rooms.ts:77`
4. After the commit: queued events are emitted, the engine does its network work, and encrypted events are decrypted and emitted. `packages/client/src/e2ee/engine.ts:344`

## If you change this

- **Hits:** the order in which applications see events, and what survives a crash.
- **Does not hit:** the server.

## Surfaces

| Surface | Role |
|---|---|
| applications | listen to the emitted events |

## See

- Objects: [MatrixClient](../objects/client/matrix-client.md), [RoomSync](../objects/client/room-sync.md), [E2EE engine](../objects/client/e2ee-engine.md)
- Source: `packages/client/src/client.ts`
