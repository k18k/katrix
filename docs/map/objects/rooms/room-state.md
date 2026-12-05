---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/rooms.ts
description: how the state after each event and the room's current state are stored
---

# Room state: snapshots and current state

State is a map from `(type, state_key)` to an event ID. The state after an event is a snapshot (`state_snapshots`); the room's state now is `current_state`, with `memberships` as its index by user.

## Why this shape

Every event needs the state before it for authorisation, so state is stored per event; storing a full map per state event would grow quadratically, so a snapshot is a delta on its predecessor and a full map every 64 deltas. Current state is kept separately because the room can have several forward extremities, whose states are resolved.

## Shape

- `snapshotIds(id)` folds a snapshot's deltas into a full map of event IDs; `stateIdsToMap` loads the events.
- A non-state event reuses its predecessor's snapshot; a state event writes a delta or, at depth 64, a full snapshot.
- `currentState(roomId)` reads `current_state`; `storeEvent` recomputes it from the forward extremities with `resolveState` when there is more than one.
- `memberships` holds one row per user and room with the membership and its stream position; `/sync` finds a user's rooms there.

Citations: `packages/server/src/core/rooms.ts:204`, `packages/server/src/core/rooms.ts:221`, `packages/server/src/core/rooms.ts:242`, `packages/server/src/core/rooms.ts:299`, `packages/server/src/core/rooms.store.ts:14`, `packages/server/src/core/stateres.ts:61`, `packages/server/src/storage/schema.ts:91`, `packages/server/src/storage/schema.ts:166`, `packages/server/src/storage/schema.ts:170`

## Connected to

- **owns:** tables `state_snapshots`, `current_state`, `memberships`, `forward_extremities`
- **owned-by:** [room service](room-service.md)
- **joins:** `authrules.ts` (what an event may do given state) and `stateres.ts` (which of two states wins)
- **looks-like-but-is-not:** `user_inbox_states`, the per-user copy of state in the [inbox proof of concept](../sync/inbox.md)

## If you change this

- **Hits:** a change to how `current_state` or `memberships` are written reaches `/sync`, device-list sharing, push and federation destinations, which all read them; a change to snapshots needs a migration of existing rows.
- **Does not hit:** event content or signatures.

## Surfaces

| Surface | Role |
|---|---|
| auth rules, state resolution | read state before an event |
| `/sync`, room handlers | read current state and memberships |

## See

- Source: `packages/server/src/core/rooms.ts`
