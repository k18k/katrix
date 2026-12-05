---
type: process
status: verified
verified: 2026-12-05, main at db89d33
description: a /sync request waits for a change, then builds what the user has not seen
consumes: [../objects/server-core/stream-positions.md, ../objects/rooms/room-state.md, ../objects/sync/notifier.md]
produces: []
---

# A sync is answered

A long-polling request sleeps until something changed for its user, then reads what changed since its token.

## Input → Movement → Output

Input: a token (a stream position) and a timeout. Movement: build up to the current position; if nothing is new, wait for a wake-up and build again. Output: the changes and the next token.

## Why this shape

The request registers for wake-ups before it reads the position, otherwise a change between the read and the wait would be missed. It builds only up to the position below which every write is committed, otherwise a late commit below its next token would never be sent.

## Steps

1. The route authenticates, loads the filter and calls `longPoll`. `packages/server/src/api/sync.ts:836`
2. `longPoll` listens for the user's wake-ups, then reads the stream position. `packages/server/src/api/longpoll.ts:27`
3. `buildSync` reads the user's memberships, ignored users, to-device messages, key counts and account data together; on a single instance the change tracker answers what it can. `packages/server/src/api/sync.ts:520`
4. `changesSince` finds the rooms with something new. `packages/server/src/api/sync.ts:365`
5. Changed joined rooms are built a few at a time: timeline, state, receipts, account data, unread counts. `packages/server/src/api/sync.ts:695`
6. Presence and device-list changes of users sharing rooms are added, and the next token is formed. `packages/server/src/api/sync.ts:717`, `packages/server/src/api/sync.ts:807`
7. An empty incremental build waits for the next wake-up or the timeout. `packages/server/src/api/sync.ts:836`

## If you change this

- **Hits:** delivery times in the load test; the `SyncResponse` type in `@katrix/shared` and the client's `parseV3`.
- **Does not hit:** how events are stored or sent over federation.

## Surfaces

| Surface | Role |
|---|---|
| every client | long-polls |
| sliding sync | shares `longPoll` and `roomTimeline` |

## See

- Objects: [/sync](../objects/sync/sync-v3.md), [notifier](../objects/sync/notifier.md), [change tracker](../objects/sync/change-tracker.md), [stream positions](../objects/server-core/stream-positions.md)
- Source: `packages/server/src/api/sync.ts`
