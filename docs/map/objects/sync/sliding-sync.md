---
type: object
cluster: sync
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/api/slidingsync.ts
description: the list-based sync endpoint and its per-connection state
---

# Sliding sync (MSC4186)

Simplified sliding sync, as Element X uses it: the client asks for windows of its room list and for subscriptions, and gets only rooms it does not have yet in the form it asked for.

## Why this shape

The client says what it wants per room (how much timeline, which state), so the server must remember per connection which rooms it already sent and with which request; that state is in the database so a client survives a server restart. A client may repeat its last request after a lost response, so the previous position stays valid and the rooms of the lost response are sent again.

## Shape

- The route is `POST /_matrix/client/unstable/org.matrix.simplified_msc3575/sync`, a procedure with a schema for the whole body.
- `ConnectionState` (table `sliding_sync_connections`, by user, device and `conn_id`): the rooms sent with their config and counts, the previous position, the to-device position.
- `buildResponse` sorts and windows the lists and builds each room with `buildRoom`; `buildExtensions` adds to-device, E2EE, account data, receipts, typing and thread subscriptions.
- The long-poll loop is the one `/sync` uses (`longPoll`), and room timelines come from the same `roomTimeline`.
- An unknown position is answered with `M_UNKNOWN_POS`, and the client starts a new connection.

Citations: `packages/server/src/api/slidingsync.ts:16`, `packages/server/src/api/slidingsync.ts:85`, `packages/server/src/api/slidingsync.ts:136`, `packages/server/src/api/slidingsync.ts:142`, `packages/server/src/api/slidingsync.ts:184`, `packages/server/src/api/slidingsync.ts:295`, `packages/server/src/api/slidingsync.ts:405`, `packages/server/src/api/slidingsync.ts:173`

## Connected to

- **owns:** table `sliding_sync_connections`
- **owned-by:** the route table ([HTTP layer](../server-core/http-requests.md))
- **joins:** [/sync](sync-v3.md) for `longPoll` and `roomTimeline`; [notifier](notifier.md); [stream positions](../server-core/stream-positions.md)
- **looks-like-but-is-not:** the original sliding sync proxy protocol (MSC3575) with list operations; this is the simplified form, which only shares its path

## If you change this

- **Hits:** Element X and other clients of this endpoint; a change to `roomTimeline` or `longPoll` reaches it as well as `/sync`.
- **Does not hit:** the client SDK in `packages/client`, whose default transport is `/sync` v3.

## Surfaces

| Surface | Role |
|---|---|
| Element X | its only sync |
| Complement's sliding sync tests | exercise it |

## See

- Source: `packages/server/src/api/slidingsync.ts`
