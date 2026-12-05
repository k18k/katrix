---
type: object
cluster: accounts
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/admin.ts
description: hs.admin: what an operator or an embedding application does to accounts and rooms
---

# Admin service

`AdminService` (`hs.admin`): users, registration tokens, rooms, media and server notices, as functions.

## Why this shape

Applications used to write the homeserver's rows by hand for what no function did. Each such need gets a function here instead (issue #146), and the same functions back the Synapse-compatible `/_synapse/admin` routes.

## Shape

- Users: `createUser`, `getUser`, `listUsers`, `setAdmin`, `setLocked`, `setSuspended`, `resetPassword`, `removePassword`, `deactivateUser`.
- For embedding applications: `getAccountData`, `setAccountData`, `linkSsoIdentity`, `joinUser`.
- Rooms and media: `listRooms`, `deleteRoom`, `deleteMedia`, `purgeMediaBefore`; `sendServerNotice`.

Citations: `packages/server/src/core/admin.ts:18`, `packages/server/src/core/admin.ts:27`, `packages/server/src/core/admin.ts:91`, `packages/server/src/core/admin.ts:105`, `packages/server/src/core/admin.ts:110`, `packages/server/src/core/admin.ts:118`, `packages/server/src/core/admin.ts:203`

## Connected to

- **owns:** no table of its own
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [sessions](auth-sessions.md), [room service](../rooms/room-service.md), `api/admin.ts`
- **looks-like-but-is-not:** the admin room (`core/adminroom.ts`), which runs commands sent as messages

## If you change this

- **Hits:** any changed signature here breaks embedding applications and `test/api/embedding.test.ts`.
- **Does not hit:** the Client-Server API.

## Surfaces

| Surface | Role |
|---|---|
| embedding applications | call it directly |
| `/_synapse/admin` routes, the admin room | call it |

## See

- Source: `packages/server/src/core/admin.ts`
