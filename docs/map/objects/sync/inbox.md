---
type: object
cluster: sync
universe: leftover
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/inbox.ts
description: rows per member written when an event is stored; off by default
---

# Per-user inbox (proof of concept)

`InboxService` (`hs.inbox`): with the option `inbox`, each stored event writes a row per local member, and `/sync` returns the user's rows instead of working out what changed.

## Why this shape

It moves the work from every reader to the one write. It is a proof of concept, off by default and on the backlog (issue #153): unread counts live in memory per process, and threads, redactions, backfill, federation joins and migration are missing.

## Shape

- `deliver(ev, recipients)` writes `user_inbox_events`; `stateChanged(...)` keeps `user_inbox_states`, a copy of room state per member.
- `since`, `latest` and `states` are what `/sync` reads.
- With the option on, the `notifications` rows are not written.

Citations: `packages/server/src/core/inbox.ts:21`, `packages/server/src/core/inbox.ts:31`, `packages/server/src/core/inbox.ts:70`, `packages/server/src/core/push.ts:91`, `packages/server/src/core/rooms.store.ts:257`, `packages/server/src/api/sync.ts:428`, `packages/server/src/storage/schema.ts:158`

## Connected to

- **owns:** tables `user_inbox_events`, `user_inbox_states`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [push](push.md), which decides the recipients; [/sync](sync-v3.md)
- **looks-like-but-is-not:** `to_device` messages, which the spec also calls a device inbox

## If you change this

- **Hits:** only deployments that set `inbox: true`, and `test/api/inbox.test.ts`.
- **Does not hit:** the default path: with the option off none of this code runs.

## Surfaces

| Surface | Role |
|---|---|
| the load test server | `INBOX=1` |

## See

- Source: `packages/server/src/core/inbox.ts`
