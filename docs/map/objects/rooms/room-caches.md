---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/rooms.cache.ts
description: what the room service keeps in memory and how it is invalidated
---

# Room caches

`RoomCaches`: eight in-memory caches of the room tables, shared by the room service and the modules that store events.

## Why this shape

Reading state and events from the database on every request was the main cost of the server. The caches are only safe because every write updates them after its commit and tells other instances to drop theirs; on a single instance they can never be stale.

## Shape

- `events`, `outliers`, `snapshots`, `snapshotDepths` are bounded LRU caches; `state`, `extremities`, `versions`, `sharing` are maps by room or user.
- `forget(msg)` drops what another instance's write made stale; `forgetChangeable()` drops everything that can change, after cluster messages may have been lost.
- `forgetSharing(state, changedUsers)` drops only the sharing sets a membership change can alter.
- A cached state map is replaced by a new map, never mutated: readers key derived values on the map object.

Citations: `packages/server/src/core/rooms.cache.ts:13`, `packages/server/src/core/rooms.cache.ts:24`, `packages/server/src/core/rooms.cache.ts:36`, `packages/server/src/core/rooms.cache.ts:54`, `packages/server/src/core/rooms.ts:119`, `packages/server/src/core/rooms.ts:131`, `packages/server/src/core/rooms.store.ts:203`

## Connected to

- **owns:** nothing persistent
- **owned-by:** [room service](room-service.md)
- **joins:** [cluster adapter](../server-core/cluster-adapter.md): the `invalidate` channel and the room lock, which drops a room's entries when another instance may have written
- **looks-like-but-is-not:** the [change tracker](../sync/change-tracker.md), which caches other tables for `/sync` and exists only on a single instance

## If you change this

- **Hits:** a write to a room table that skips the cache update or `hs.rooms.invalidate` serves stale state, on this instance or on the others.
- **Does not hit:** the database or the wire: removing a cache changes speed, not results.

## Surfaces

| Surface | Role |
|---|---|
| `storeEvent`, `completePartialState` | write after commit |
| room service reads | fill on miss |

## See

- Source: `packages/server/src/core/rooms.cache.ts`
