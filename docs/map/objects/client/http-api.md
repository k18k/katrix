---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/client/src/http/api.ts
description: typed requests: an endpoint key gives its params, body and response types
---

# HTTP API of the client

`MatrixHttpApi`: `api.endpoint("POST /v3/logout", params, opts)` sends a request whose parameter, body and response types come from the endpoint map.

## Why this shape

The endpoint map is shared with the server, which must return the same response type from its procedure, so a mismatch between the two is a compile error and not a bug found by a user.

## Shape

- `endpoint(key, params, opts)` builds the path from the key's template and returns `EndpointResponse<K>`.
- Waiting out a 429 and refreshing an expired token happen here, below every feature.

Citations: `packages/client/src/http/api.ts:19`, `packages/client/src/http/api.ts:68`, `packages/client/src/http/api.ts:91`

## Connected to

- **owns:** nothing
- **owned-by:** [MatrixClient](matrix-client.md)
- **joins:** [client endpoints](../shared/client-endpoints.md)
- **looks-like-but-is-not:** `HttpAdapter` (`http/adapter.ts`), the replaceable `fetch` underneath

## If you change this

- **Hits:** every feature module of the client.
- **Does not hit:** the server, unless the endpoint map changes.

## Surfaces

| Surface | Role |
|---|---|
| every feature module | sends through it |

## See

- Source: `packages/client/src/http/api.ts`
