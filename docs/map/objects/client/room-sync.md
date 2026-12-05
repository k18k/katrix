---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/client/src/sync/rooms.ts
description: applies a sync round's rooms to the Room models and the store
---

# RoomSync

`RoomSync`: takes the rooms of a sync response and updates the `Room` objects, their timelines, state and relations, and what is persisted.

## Why this shape

It left `client.ts` so that applying a sync is one unit that works on a `SyncRound`: the open transaction plus the lists of things to do after the commit (events to emit, events to decrypt).

## Shape

- `apply(round, rooms)` handles joined, invited, left and knocked rooms.
- `applyState` and `indexRelations` update room state and the relations index for each event.
- `load(store)` and `persist(tx, room)` read and write rooms.

Citations: `packages/client/src/sync/rooms.ts:19`, `packages/client/src/sync/rooms.ts:69`, `packages/client/src/sync/rooms.ts:77`, `packages/client/src/sync/rooms.ts:90`, `packages/client/src/sync/rooms.ts:251`, `packages/client/src/sync/rooms.ts:278`

## Connected to

- **owns:** the map of `Room` objects
- **owned-by:** [MatrixClient](matrix-client.md)
- **joins:** [Room model](room-model.md), [store](client-store.md)
- **looks-like-but-is-not:** `sync/v3.ts`, which fetches and parses a response but applies nothing

## If you change this

- **Hits:** what applications see in `client.getRoom(...)` after each sync, and the stored format of rooms (existing stores must still load).
- **Does not hit:** the sync transport or E2EE key handling.

## Surfaces

| Surface | Role |
|---|---|
| `MatrixClient.processSync` | calls `apply` |

## See

- Source: `packages/client/src/sync/rooms.ts`
