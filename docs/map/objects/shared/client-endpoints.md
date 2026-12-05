---
type: object
cluster: shared
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/shared/src/api/endpoints.ts
description: one map of Client-Server API endpoints to their request and response types
---

# ClientEndpoints

`ClientEndpoints`: keys like `"POST /v3/logout"`, each with `request` and `response` types. The client builds requests from it; the server's procedures are checked against it.

## Why this shape

It is the one place the two packages agree on the wire. `@katrix/shared` is private and bundled into both, and it must stay plain ECMAScript with no platform APIs, because the client runs in browsers and React Native.

## Shape

- `ClientEndpoint`, `EndpointRequest<K>`, `EndpointResponse<K>`, `EndpointParams<K>` derive from the map.
- `endpointPath(template, params)` fills a path.
- The request and response types live beside it in `api/` (rooms, account, keys, auth, push, sync, media).

Citations: `packages/shared/src/api/endpoints.ts:29`, `packages/shared/src/api/endpoints.ts:214`, `packages/shared/src/api/endpoints.ts:231`, `packages/shared/src/index.ts:1`, `packages/server/src/http/procedure.ts:19`, `packages/client/src/http/api.ts:91`

## Connected to

- **owns:** the wire types of the Client-Server API
- **owned-by:** `@katrix/shared`
- **joins:** [HTTP layer of the server](../server-core/http-requests.md), [HTTP API of the client](../client/http-api.md)
- **looks-like-but-is-not:** the database row types (`RowOf`), which are derived from the server's schema

## If you change this

- **Hits:** both packages at compile time: a changed response type fails the server's procedure and the client's callers until both agree.
- **Does not hit:** endpoints that are not in the map yet (server handlers registered without `endpoint`).

## Surfaces

| Surface | Role |
|---|---|
| server procedures | checked against it |
| client features | call through it |

## See

- Source: `packages/shared/src/api/endpoints.ts`
