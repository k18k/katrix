---
type: object
cluster: server-core
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/storage/types.ts
description: the adapter contract, the typed view of it, and the tables in schema.ts
---

# Database adapter and schema

The storage contract (`DatabaseAdapter`), the typed view services use (`Database`, `RowOf`, `NewRow`), and the tables (`schema`).

## Why this shape

The homeserver speaks a small set of operations (create, upsert, find, update, delete, max) so SQLite, Postgres, MySQL and an in-memory adapter can all implement it and pass one conformance suite. The schema is one object; row types are derived from it, so a new field is declared once.

## Shape

- `DatabaseAdapter`: the operations, with optional `migrate`, `transaction`, `findManyBatch` and `upsertMany` that faster adapters add.
- `typedDatabase(adapter)` gives `hs.db`: the same operations with model names and fields checked against the schema.
- `schema` holds about 55 tables; the ones most code touches are `events`, `state_snapshots`, `current_state`, `memberships`, `account_data`, `receipts`, `to_device`, `notifications`, `outliers`, `forward_extremities`.
- `readBatch`, `readGroups` and `coalesceReads` send reads issued in the same turn together; `upsertMany` writes several rows in few statements.
- Tables with a `stream` field are the ones `/sync` reads by position (see [stream positions](stream-positions.md)).

Citations: `packages/server/src/storage/types.ts:92`, `packages/server/src/storage/database.ts:13`, `packages/server/src/storage/database.ts:25`, `packages/server/src/storage/database.ts:65`, `packages/server/src/storage/schema.ts:19`, `packages/server/src/storage/schema.ts:71`, `packages/server/src/storage/batch.ts:8`, `packages/server/src/storage/batch.ts:31`, `packages/server/src/storage/batch.ts:58`

## Connected to

- **owns:** every persistent fact of the server
- **owned-by:** [Homeserver](homeserver.md) (`hs.db`, `hs.transaction`)
- **joins:** [change tracker](../sync/change-tracker.md), which wraps the adapter on a single instance
- **looks-like-but-is-not:** the [cluster adapter](cluster-adapter.md) also stores rows (locks, sequences, key-value), in its own tables outside this schema

## If you change this

- **Hits:** a new or changed field in `schema.ts` changes the row types everywhere it is read, needs every SQL dialect to migrate it (`storage/sql.ts`), and may need the change tracker to know the table; a change to `DatabaseAdapter` reaches `memory.ts`, `sql.ts`, the conformance suite and adapters written by applications.
- **Does not hit:** the client SDK or `@katrix/shared`: wire types are not row types.

## Surfaces

| Surface | Role |
|---|---|
| every service and handler | reads and writes through `hs.db` |
| applications on 0.4 | write rows through `homeserver.db` (kept for them) |
| adapter authors | implement `DatabaseAdapter`, run `adapterConformance` |

## See

- Source: `packages/server/src/storage/types.ts`
