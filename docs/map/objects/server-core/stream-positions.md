---
type: object
cluster: server-core
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/cluster.ts
description: the one increasing number that orders every change /sync can see
---

# Stream positions

`StreamManager` (`hs.streams`): allocates the position a write gets and tells readers up to which position everything is committed.

## Why this shape

A sync token is a position, so a row committed late with a lower position would be skipped forever. A writer therefore announces itself as busy before it takes a position, and readers only read up to the lowest position still in flight on any writer.

## Shape

- `allocate()` returns a lease `{ id, done() }`; the caller must call `done()` once its rows are committed. `write(fn)` wraps both.
- `position()` is the highest position below which every writer has finished; `/sync` builds its response up to it.
- `backfillId()` gives decreasing negative positions for historical events.
- A lease held for over 5 s is logged with the place that took it; one held for 60 s is completed by a timer.

Citations: `packages/server/src/core/cluster.ts:148`, `packages/server/src/core/cluster.ts:170`, `packages/server/src/core/cluster.ts:246`, `packages/server/src/core/cluster.ts:287`

## Connected to

- **owns:** the `stream` value of rows in `events`, `account_data`, `receipts`, `to_device`, `memberships`, `presence` and the other stream tables
- **owned-by:** [Homeserver](homeserver.md)
- **joins:** [cluster adapter](cluster-adapter.md) for the sequence; [notifier](../sync/notifier.md), which holds a wake-up until its position is visible
- **looks-like-but-is-not:** an event's `depth` or `origin_server_ts`: neither orders `/sync`

## If you change this

- **Hits:** anything that holds a lease longer delays every `/sync` on every instance; a write to a stream table without a position never reaches clients.
- **Does not hit:** federation ordering, which follows the event graph (`prev_events`, `depth`).

## Surfaces

| Surface | Role |
|---|---|
| `storeEvent` | holds a lease from before the transaction until push and inbox rows are written |
| `/sync`, sliding sync | read `position()` |
| applications on 0.4 | `homeserver.streams.write` for rows they write themselves |

## See

- Source: `packages/server/src/core/cluster.ts`
