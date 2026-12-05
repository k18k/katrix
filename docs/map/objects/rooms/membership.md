---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/membership.ts
description: joining, inviting, leaving, kicking and banning, local or over federation
---

# Membership

`MembershipService` (`hs.membership`): turns a membership change into the right event, locally or through another server.

## Why this shape

A join may have to go through a server that is already in the room, and an invite to a remote user through theirs, so membership is more than sending an `m.room.member` event. It left `core/rooms.ts` for that reason; the room service still exposes `join`, `invite` and `setMembership` for applications.

## Shape

- `join(userId, roomId, extra)`: local when this server is in the room, else `joinRemoteRoom` over federation.
- `invite(roomId, sender, target, ...)` and `setMembership(...)` for leave, kick, ban, unban, knock.
- `resolveRoom(idOrAlias)` resolves an alias, asking other servers if needed.
- `propagateProfile(userId)` updates the user's member events after a profile change.

Citations: `packages/server/src/core/membership.ts:19`, `packages/server/src/core/membership.ts:71`, `packages/server/src/core/membership.ts:186`, `packages/server/src/core/membership.ts:243`, `packages/server/src/core/membership.ts:316`, `packages/server/src/core/rooms.ts:665`

## Connected to

- **owns:** no table of its own; it writes through [room service](room-service.md)
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [federation service](../federation/federation-service.md) for remote joins, leaves, knocks and invites
- **looks-like-but-is-not:** the `memberships` table, which [room state](room-state.md) owns

## If you change this

- **Hits:** a signature change breaks `hs.rooms.join` and `hs.rooms.invite`, which forward their arguments, and with them embedding applications.
- **Does not hit:** how membership is stored or synced.

## Surfaces

| Surface | Role |
|---|---|
| `api/membership.ts` | the HTTP routes |
| `admin.joinUser`, embedding applications | through `hs.rooms.join` |

## See

- Source: `packages/server/src/core/membership.ts`
