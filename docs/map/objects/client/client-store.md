---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/client/src/storage/store.ts
description: key-value storage with units of work; adapters for memory, IndexedDB and SQLite
---

# Client store

`Store` and `Transaction`: the client's durable state (keys, sessions, the sync token, rooms) as JSON values in named stores, written in atomic batches through a `StorageAdapter`.

## Why this shape

IndexedDB commits a transaction as soon as the code awaits anything else, so the client cannot hold one open while it works. A unit of work therefore collects its writes in memory, reads through them, and hands the adapter one finished batch at the end. That is also what lets a sync response, its keys and the new token be committed together.

## Shape

- `store.transaction(task)` runs one unit of work at a time; `tx.put` and `tx.delete` queue writes, `tx.get` and `tx.list` see them, and `tx.onCommit(fn)` runs after the batch is durable.
- `StorageAdapter`: `get`, `list(store, prefix)`, and `write(batch)`, which must apply all or nothing.
- `STORES` names the stores: the Olm account, Olm and Megolm sessions, message indices for replay detection, devices, sync, rooms, client.
- Adapters: `memoryStorage()`, `indexedDbStorage(...)`, `sqliteStorage(db)`.
- One client instance must be the only writer of its storage; two would overwrite each other's crypto state.

Citations: `packages/client/src/storage/store.ts:21`, `packages/client/src/storage/store.ts:40`, `packages/client/src/storage/store.ts:56`, `packages/client/src/storage/store.ts:99`, `packages/client/src/storage/store.ts:107`, `packages/client/src/storage/adapter.ts:23`, `packages/client/src/storage/adapter.ts:52`, `packages/client/src/storage/adapter.ts:57`, `packages/client/src/storage/memory.ts:35`, `packages/client/src/adapters/indexeddb.ts:124`, `packages/client/src/adapters/sqlite.ts:100`

## Connected to

- **owns:** everything the client keeps between runs
- **owned-by:** [MatrixClient](matrix-client.md)
- **joins:** [E2EE engine](e2ee-engine.md), [RoomSync](room-sync.md)
- **looks-like-but-is-not:** the server's `DatabaseAdapter`: this is key-value, with no queries

## If you change this

- **Hits:** a new store name needs the IndexedDB adapter to create it (a schema upgrade for existing users); a change to a stored value's shape must still read what existing installations hold.
- **Does not hit:** the server, or the wire.

## Surfaces

| Surface | Role |
|---|---|
| `MatrixClient.processSync` | one unit of work per sync round |
| applications | pass an adapter, or write one (for example for MMKV) |

## See

- Source: `packages/client/src/storage/store.ts`
