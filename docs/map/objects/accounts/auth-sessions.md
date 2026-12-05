---
type: object
cluster: accounts
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/auth.ts
description: hs.auth: devices, access and refresh tokens, login tokens
---

# Sessions and access tokens

`AuthService` (`hs.auth`): creates sessions (a device and its access token), authenticates a token into a `Session`, and issues one-time login tokens.

## Why this shape

Every request authenticates, so a token resolves to a cached `Session`; revocation must reach every instance at once, which is why invalidation is published through the cluster adapter (a missed one once left revoked tokens valid, issue #92).

## Shape

- `Session`: `userId`, `deviceId`, `isGuest`, `isAdmin`, `locked`, the token, and the application service when one is acting.
- `createSession(userId, opts)` returns `access_token`, `device_id` and optionally a refresh token; `authenticate(token, ip)` returns the session or throws `M_UNKNOWN_TOKEN`.
- `createLoginToken` and `consumeLoginToken` let an application sign a user in without a password.
- `deleteDevice` and `deleteAllDevices` remove tokens and keys of devices.

Citations: `packages/server/src/core/auth.ts:8`, `packages/server/src/core/auth.ts:37`, `packages/server/src/core/auth.ts:55`, `packages/server/src/core/auth.ts:101`, `packages/server/src/core/auth.ts:232`, `packages/server/src/core/auth.ts:239`, `packages/server/src/http/handler.ts:136`

## Connected to

- **owns:** tables `devices`, `access_tokens`, `login_tokens`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [HTTP layer](../server-core/http-requests.md) (`ctx.auth()`)
- **looks-like-but-is-not:** `UserAuthAdapter` (`adapters/auth.ts`), which checks passwords and decides who may register; and user-interactive auth (`api/uia.ts`), which re-confirms an existing session

## If you change this

- **Hits:** a change to `Session` reaches every handler; changed signatures of `createSession`, `authenticate`, `createLoginToken`, `consumeLoginToken` or `deleteAllDevices` break embedding applications.
- **Does not hit:** how passwords are checked or stored.

## Surfaces

| Surface | Role |
|---|---|
| every authenticated route | through `ctx.auth()` |
| embedding applications | create sessions and login tokens |

## See

- Source: `packages/server/src/core/auth.ts`
