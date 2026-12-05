---
type: object
cluster: sync
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/api/sync.ts
description: the long-polling endpoint clients get all changes from
---

# /sync (v3)

`GET /sync`: everything that changed for a user since a token, built by `buildSync` and long-polled by `longPoll`.

## Why this shape

A sync works out per reader what changed, so its cost is reads. The code is shaped by avoiding them: independent reads go to the database together, rooms are built a few at once, and on a single instance the change tracker answers reads whose result it knows.

## Shape

- `sync(ctx)` parses the request and calls `longPoll`, which builds up to the current stream position and, while nothing is new, waits for a wake-up for the user.
- `buildSync`: one batch of per-user reads (memberships, ignored users, to-device, key counts, account data), then `changesSince` to find the rooms that changed, then each joined room (`roomTimeline`, receipts, account data, unread counts), then presence and device lists.
- A token is a stream position plus the to-device position (`next_batch`).
- At most `maxConcurrentSyncs` builds run at once (`syncSlots`).
- With the `inbox` option the room sections come from the user's inbox rows (`inboxRoom`).

Citations: `packages/server/src/api/sync.ts:836`, `packages/server/src/api/sync.ts:488`, `packages/server/src/api/sync.ts:520`, `packages/server/src/api/sync.ts:365`, `packages/server/src/api/sync.ts:113`, `packages/server/src/api/sync.ts:695`, `packages/server/src/api/sync.ts:807`, `packages/server/src/api/longpoll.ts:17`

## Connected to

- **owns:** no table
- **owned-by:** the route table ([HTTP layer](../server-core/http-requests.md))
- **joins:** [notifier](notifier.md), [change tracker](change-tracker.md), [stream positions](../server-core/stream-positions.md), [push](push.md) for unread counts, [room service](../rooms/room-service.md)
- **looks-like-but-is-not:** [sliding sync](sliding-sync.md) shares `roomTimeline` and `longPoll` but has its own request, response and connection state

## If you change this

- **Hits:** the response shape is the `SyncResponse` type in `@katrix/shared` and what the client's `parseV3` reads; any change in which reads run shows in the load test.
- **Does not hit:** how events are stored.

## Surfaces

| Surface | Role |
|---|---|
| every Matrix client | long-polls it |
| the load test (`loadtest/k6/matrix.js`) | measures delivery through it |

## See

- Source: `packages/server/src/api/sync.ts`
