---
type: object
cluster: sync
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/notifier.ts
description: wakes waiting /sync requests, on every instance, once a change is visible
---

# Notifier

`Notifier` (`hs.notifier`): `notify(userIds, pos)` wakes the long-polling requests of those users.

## Why this shape

Writes complete out of order, so a change can be committed while an earlier write still holds the stream position below it. A wake-up carries the position of its change and is held until that position is visible; otherwise the woken request would build, see nothing, and sleep through the change.

## Shape

- `notify(userIds, pos?)` wakes locally and publishes to other instances on the `notify` channel.
- `listen(userId)` registers before the position is read, so no wake-up is missed during a build; `wait` resolves with the position of the change.
- `advanced()` is called when a write of this instance completes and releases held wake-ups.

Citations: `packages/server/src/core/notifier.ts:34`, `packages/server/src/core/notifier.ts:73`, `packages/server/src/core/notifier.ts:86`, `packages/server/src/core/notifier.ts:140`, `packages/server/src/api/longpoll.ts:27`

## Connected to

- **owns:** nothing persistent
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [stream positions](../server-core/stream-positions.md), [cluster adapter](../server-core/cluster-adapter.md)
- **looks-like-but-is-not:** push notifications ([push](push.md)), which go to devices, not to open requests

## If you change this

- **Hits:** a write that clients must see and that does not call `notify` is only delivered at the next unrelated wake-up or timeout.
- **Does not hit:** what a sync returns: the notifier decides when a request builds, never what it contains.

## Surfaces

| Surface | Role |
|---|---|
| `storeEvent` and every stream write | call `notify` |
| `longPoll` | listens |

## See

- Source: `packages/server/src/core/notifier.ts`
