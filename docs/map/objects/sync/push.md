---
type: object
cluster: sync
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/push.ts
description: evaluates push rules for each stored event; notifications and unread counts
---

# Push and unread counts

`PushService` (`hs.push`): for every stored event, evaluates each local member's push rules, writes a `notifications` row for those notified and sends to their pushers.

## Why this shape

Unread counts in `/sync` are counts of notification rows after the user's read receipt, so the rows are written when the event is stored, under the event's stream lease; that makes push part of the cost of every message.

## Shape

- `onEvent(ev, state, version)` runs inside `storeEvent`; the rows of one event go in one multi-row write.
- `unreadCounts(userId, roomId)` gives room and per-thread counts.
- Rule evaluation itself is `evaluatePushRules` in `@katrix/shared`, so the client evaluates the same way.

Citations: `packages/server/src/core/push.ts:30`, `packages/server/src/core/push.ts:37`, `packages/server/src/core/push.ts:148`, `packages/server/src/core/rooms.store.ts:261`, `packages/shared/src/push.ts:211`

## Connected to

- **owns:** tables `notifications`, `pushers`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [/sync](sync-v3.md) for counts; [inbox](inbox.md) when that option is on
- **looks-like-but-is-not:** the [notifier](notifier.md), which wakes open requests

## If you change this

- **Hits:** a slower `onEvent` lengthens every event write and holds its stream position; a change to rule evaluation in `@katrix/shared` changes the client's local notifications too.
- **Does not hit:** what `/sync` returns apart from the unread counts.

## Surfaces

| Surface | Role |
|---|---|
| `storeEvent` | calls `onEvent` |
| `/sync`, `/notifications` | read counts and rows |

## See

- Source: `packages/server/src/core/push.ts`
