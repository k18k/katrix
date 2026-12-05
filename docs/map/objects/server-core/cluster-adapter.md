---
type: object
cluster: server-core
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/cluster.ts
description: locks, sequences, publish/subscribe and shared key-value across instances
---

# Cluster adapter

`ClusterAdapter`: what several homeserver instances on one database coordinate through. `localCluster()` is the in-process default; `postgresCluster(pool)` is the multi-node one.

## Why this shape

Coordination is its own adapter, apart from the data, so a single process pays nothing for it and a cluster can put it on connections of its own. A lock is a lease row, not a held connection: holding connections for locks once exhausted the pool and hung the server (issue #29).

## Shape

- The contract: `nextId`/`currentId`/`advance` for sequences, `lock(key, fn)`, `publish`/`subscribe`, and `get`/`set`/`setIfAbsent`/`delete`/`entries` for short-lived shared values.
- Postgres locks are leases in the key-value table, renewed while `fn` runs; a lost lease makes `hs.transaction` refuse to start or commit (`assertLeases`).
- Releasing a lock notifies waiters over `LISTEN/NOTIFY`; polling is the fallback.
- `CLUSTER_RESYNC` is a local signal that messages may have been missed, so subscribers drop their caches.

Citations: `packages/server/src/core/cluster.ts:9`, `packages/server/src/core/cluster.ts:36`, `packages/server/src/core/cluster.ts:47`, `packages/server/src/core/cluster.ts:52`, `packages/server/src/adapters/cluster.ts:196`, `packages/server/src/adapters/cluster.ts:253`

## Connected to

- **owns:** locks (`room:<id>`, `startup`), the `stream` and `backfill` sequences, writer states, cache invalidation and wake-up messages
- **owned-by:** [Homeserver](homeserver.md) (`hs.cluster`)
- **joins:** [stream positions](stream-positions.md), [notifier](../sync/notifier.md), [room caches](../rooms/room-caches.md)
- **looks-like-but-is-not:** the [database adapter](database.md): a cluster adapter never holds homeserver data

## If you change this

- **Hits:** a change to the contract reaches `localCluster`, `postgresCluster` and any adapter an application wrote; slower `lock` or `nextId` lengthens every event write, since both run under the room lock.
- **Does not hit:** single-instance deployments' data: with `localCluster` nothing leaves the process.

## Surfaces

| Surface | Role |
|---|---|
| room service | `withLock` per room |
| stream manager | sequences and writer state |
| notifier, room caches | publish and subscribe |

## See

- Source: `packages/server/src/core/cluster.ts`
