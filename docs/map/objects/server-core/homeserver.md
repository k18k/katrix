---
type: object
cluster: server-core
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/homeserver.ts
description: the object an application creates; wires every service
---

# Homeserver

The `Homeserver` class: what `createHomeserver(options)` returns and every handler receives as `hs`.

## Why this shape

One object holds every service, so a handler or service reaches another through `hs` and nothing is passed around. The cost is that every service is a public field; the fields applications may rely on are few (`auth`, `rooms`, `admin`, `ready`, `close`), the rest are marked `@internal` (issue #147).

## Shape

- `HomeserverOptions` is what an application passes; `ResolvedConfig` is what the services read as `hs.config`.
- The constructor builds the services in dependency order: the change tracker only without a cluster adapter, then the database wrapped for coalesced reads, streams, notifier, rooms.
- `ready` resolves after the schema is migrated under a cluster lock and stream positions are advanced past existing rows.
- `transaction(fn)` is how services write several rows atomically; it refuses to start or commit when a cluster lock's lease was lost.
- `isLocalUser(userId)` decides local or remote by the server name suffix.

Citations: `packages/server/src/homeserver.ts:49`, `packages/server/src/homeserver.ts:203`, `packages/server/src/homeserver.ts:328`, `packages/server/src/homeserver.ts:336`, `packages/server/src/homeserver.ts:392`, `packages/server/src/homeserver.ts:408`, `packages/server/src/homeserver.ts:506`, `packages/server/src/homeserver.ts:531`

## Connected to

- **owns:** [the database](database.md), [the cluster adapter](cluster-adapter.md), [stream positions](stream-positions.md), [the router](http-requests.md), every service in the other clusters
- **owned-by:** the embedding application
- **joins:** [room service](../rooms/room-service.md), [auth sessions](../accounts/auth-sessions.md), [admin service](../accounts/admin-service.md)
- **looks-like-but-is-not:** `ResolvedConfig` is not `HomeserverOptions`: options are optional and nested, the config is resolved once in the constructor

## If you change this

- **Hits:** a new option touches `HomeserverOptions`, `ResolvedConfig`, the constructor and the README's Options section; a renamed or removed public field breaks embedding applications and `packages/server/test/api/embedding.test.ts`.
- **Does not hit:** the route handlers when a service is added: they only see it once a handler uses it. Adding a field does not touch [the schema](database.md).

## Surfaces

| Surface | Role |
|---|---|
| embedding applications (Vatro, `k18k/pbks`) | call `auth`, `rooms`, `admin`, `db`, `streams`, `ready` |
| route handlers in `api/` | read everything through `ctx.hs` |
| `apps/public` | creates one |

## See

- Source: `packages/server/src/homeserver.ts`
