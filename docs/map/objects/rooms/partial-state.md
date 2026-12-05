---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/core/partialstate.ts
description: rooms joined before their full state is known, and completing them
---

# Partial state (faster joins, MSC3902)

`PartialStateService` (`hs.partialState`): tracks rooms that were joined over federation without most of their member events, and fetches the full state in the background.

## Why this shape

Joining a large room means receiving every member event before the user can do anything. With `omit_members` the room is usable at once; the price is that until the full state arrives the server does not know who is in the room, so everything that depends on the member list has to wait or be redone.

## Shape

- `markPartial(roomId, joinEventId, origin, servers)` records the room in `partial_state_rooms` and starts the resync; `isPartial` and `completedAt` answer from a cache that other instances invalidate over the `partial-state` channel.
- The resync is claimed by one instance at a time through the cluster key-value store; it fetches the state before the join and calls `hs.rooms.completePartialState`, then writes `completed_stream`.
- `waitForFullState(roomId, signal)` is what `/members` and `/joined_members` wait on.
- While a room is partial: a sync without lazy-loaded members leaves it out, other servers cannot join or knock through this one, and received events are checked against partial state and re-checked on completion.
- `resume()` restarts resyncs left over by a restart.

Citations: `packages/server/src/core/partialstate.ts:16`, `packages/server/src/core/partialstate.ts:39`, `packages/server/src/core/partialstate.ts:83`, `packages/server/src/core/partialstate.ts:102`, `packages/server/src/core/partialstate.ts:153`, `packages/server/src/core/partialstate.ts:205`, `packages/server/src/core/partialstate.ts:226`, `packages/server/src/federation/index.ts:970`, `packages/server/src/api/sync.ts:635`, `packages/server/src/api/rooms.ts:336`, `packages/server/src/api/federation.ts:525`

## Connected to

- **owns:** table `partial_state_rooms`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [room service](room-service.md) (`completePartialState` in `core/rooms.partial.ts`), [federation service](../federation/federation-service.md), [device keys](../accounts/e2ee-keys.md) for device updates that arrived meanwhile
- **looks-like-but-is-not:** an outlier or a gap in the timeline: those are single events without known state, this is a whole room without its members

## If you change this

- **Hits:** `/sync` (a completed room is sent again as newly joined), the member endpoints, joins through this server, and which events received during the partial phase stay accepted.
- **Does not hit:** rooms created here or joined with their full state: they never have a row.

## Surfaces

| Surface | Role |
|---|---|
| `joinRemoteRoom` | marks a room partial |
| `/sync`, `/members`, federation join routes | ask `isPartial` or wait |
| Complement's faster-join tests | exercise it |

## See

- Source: `packages/server/src/core/partialstate.ts`
