---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/rooms.ts
description: hs.rooms: reading events and state, checking and sending events
---

# Room service

`RoomService` (`hs.rooms`): reads events and state through its caches, builds and authorises local events, checks remote ones, and hands accepted events to `storeEvent`.

## Why this shape

All writes to a room go through one lock per room, so forward extremities and current state stay consistent across instances. The service checks an event; storing it is a module of its own (`rooms.store.ts`) since issue #131.

## Shape

- `sendEvent(roomId, sender, draft, opts)`: under the room lock, dedupes by transaction ID, builds the event on the forward extremities, then `persistEvent`.
- `persistEvent`: for a remote event, auth against its own auth events, against the state before it, and against current state (soft failure); then `storeEvent`.
- `stateBefore` resolves the state of several predecessors; `MissingStateError` names predecessors whose state is unknown.
- Reads: `getEvent(s)`, `getPdu(s)`, `currentState`, `snapshotIds`, `extremities`, `membership`, `joinedMembers`, `usersSharingRooms`.
- `createRoom`, `join`, `invite`, `setMembership`, `filterVisible` and `canPeek` delegate to their modules and stay here for applications (issue #146).

Citations: `packages/server/src/core/rooms.ts:111`, `packages/server/src/core/rooms.ts:128`, `packages/server/src/core/rooms.ts:356`, `packages/server/src/core/rooms.ts:380`, `packages/server/src/core/rooms.ts:424`, `packages/server/src/core/rooms.ts:530`, `packages/server/src/core/rooms.ts:318`, `packages/server/src/core/rooms.ts:661`

## Connected to

- **owns:** [room caches](room-caches.md); tables `events`, `outliers`, `state_snapshots`, `current_state`, `forward_extremities`, `rooms`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [membership](membership.md), [room state](room-state.md), [federation service](../federation/federation-service.md), [push](../sync/push.md)
- **looks-like-but-is-not:** `api/rooms.ts` is the HTTP routes for rooms, not this service

## If you change this

- **Hits:** a changed or removed public method breaks embedding applications (`test/api/embedding.test.ts`) and many handlers; a change to `persistEvent`'s checks changes which federation events are accepted, which Complement tests.
- **Does not hit:** [sync](../sync/sync-v3.md) directly: it reads through the public methods and is only affected when their results change.

## Surfaces

| Surface | Role |
|---|---|
| handlers in `api/` | read and send |
| federation | `persistEvent` for received events |
| embedding applications | `createRoom`, `join`, `invite`, `membership`, `sendEvent` |

## See

- Source: `packages/server/src/core/rooms.ts`
