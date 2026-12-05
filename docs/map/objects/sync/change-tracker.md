---
type: object
cluster: sync
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/changes.ts
description: on a single instance, remembers what changed so /sync can skip reads
---

# Change tracker

`ChangeTracker` (`hs.changes`): wraps the database adapter and records, per key, the stream position of the last write. Null in a cluster.

## Why this shape

Most syncs find nothing new. On a single instance every write passes through this process, so it can know that nothing changed after a token without asking the database. In a cluster other instances write too, so there is no tracker and every read runs.

## Shape

- `logs`: per stream (room events, receipts, account data, to-device, ...) a bounded log of key to last position; `filterChanged(keys, pos)` keeps the keys written after `pos`.
- `values`: caches of rows that are read on every sync (a user's memberships, ignored users, key counts), dropped when a write touches them.
- `trackedReads(db, tracker, reads)` runs the reads the tracker cannot answer, together.
- `wrap(db)` is how it sees writes; a write to a tracked table through another path would not be seen.

Citations: `packages/server/src/core/changes.ts:29`, `packages/server/src/core/changes.ts:76`, `packages/server/src/core/changes.ts:131`, `packages/server/src/core/changes.ts:255`, `packages/server/src/core/changes.ts:340`, `packages/server/src/homeserver.ts:328`

## Connected to

- **owns:** nothing persistent
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [database](../server-core/database.md), [/sync](sync-v3.md)
- **looks-like-but-is-not:** [room caches](../rooms/room-caches.md), which exist in a cluster too and are invalidated by messages

## If you change this

- **Hits:** a new table that `/sync` reads needs a log or value here to be skipped, and a write that bypasses `hs.db` makes syncs miss changes on a single instance.
- **Does not hit:** cluster deployments at all.

## Surfaces

| Surface | Role |
|---|---|
| `/sync`, sliding sync | ask before reading |
| every write through `hs.db` | is noted |

## See

- Source: `packages/server/src/core/changes.ts`
