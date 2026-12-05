---
type: process
status: verified
verified: 2026-12-05, main at db89d33
description: a local or remote event goes from a draft or PDU to rows, caches, push and woken syncs
consumes: [../objects/rooms/stored-event.md, ../objects/rooms/room-state.md, ../objects/server-core/stream-positions.md]
produces: [../objects/rooms/room-caches.md, ../objects/sync/push.md, ../objects/sync/notifier.md]
---

# An event is stored

An event is checked, written with its state, and announced to everyone who must learn of it.

## Input → Movement → Output

Input: a draft from a local user (`sendEvent`) or a PDU from another server (`persistEvent`). Movement: under the room's lock the event is authorised, then stored in one transaction together with its state changes. Output: rows, updated caches, notification rows, a queued federation send, and woken `/sync` requests.

## Why this shape

If the caches were updated before the commit, a failed transaction would leave them ahead of the database. If syncs were woken before the stream position was completed, they would build, see nothing and sleep through the event. If push ran after the position was completed, a sync could return the event without its unread count.

## Steps

1. `sendEvent` takes the room lock, returns the existing event for a repeated transaction ID, and builds the event on the forward extremities. `packages/server/src/core/rooms.ts:356`, `packages/server/src/core/rooms.ts:380`
2. `persistEvent` authorises a remote event against its auth events, the state before it and current state; a local one gets the policy server's signature. `packages/server/src/core/rooms.ts:424`, `packages/server/src/core/rooms.ts:529`
3. `storeEvent` allocates the stream position. `packages/server/src/core/rooms.store.ts:39`
4. One transaction writes the snapshot, the event, relations, forward extremities, `current_state` and `memberships`. `packages/server/src/core/rooms.store.ts:118`
5. After the commit the caches are updated and other instances are told to drop theirs. `packages/server/src/core/rooms.store.ts:203`
6. Push rules run for each local member (and, with the option on, inbox rows are written). `packages/server/src/core/rooms.store.ts:261`, `packages/server/src/core/rooms.store.ts:257`
7. A local event is queued for the other servers in the room. `packages/server/src/core/rooms.store.ts:265`
8. The stream position is completed, then the room's users are woken. `packages/server/src/core/rooms.store.ts:283`, `packages/server/src/core/rooms.store.ts:276`

## If you change this

- **Hits:** every message's latency (all of it runs under the room lock, steps 3 to 8 under the stream lease), Complement, the load test's send times.
- **Does not hit:** how a sync is built; it only reads what this wrote.

## Surfaces

| Surface | Role |
|---|---|
| `PUT /rooms/:roomId/send/...` and every handler that sends | `sendEvent` |
| federation `receiveTransaction` | `persistEvent` |
| embedding applications | `hs.rooms.sendEvent` |

## See

- Objects: [room service](../objects/rooms/room-service.md), [room caches](../objects/rooms/room-caches.md), [stream positions](../objects/server-core/stream-positions.md), [push](../objects/sync/push.md), [notifier](../objects/sync/notifier.md), [federation service](../objects/federation/federation-service.md)
- Source: `packages/server/src/core/rooms.store.ts`
