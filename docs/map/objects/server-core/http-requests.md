---
type: object
cluster: server-core
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/http/handler.ts
description: how a web Request becomes a handler call: router, context, procedures, framework adapters
---

# HTTP request layer

The path from a web-standard `Request` to a route handler: `handleRequest`, the `Router`, the `RequestContext`, and `procedure` for typed endpoints.

## Why this shape

Everything is built on web-standard `Request` and `Response`, so one handler serves Node, Express, Fastify, Hono and tests that call it without a port. Authentication and the body are read lazily from the context, so a handler that needs neither pays for neither.

## Shape

- `handleRequest(hs, request)` answers CORS and calls `dispatch`, which matches the route, builds the context and maps errors: a `MatrixError` becomes its status, a network error 502, anything else 500.
- `Router.client(method, path, handler)` registers a Client-Server route under its versions (`r0`, `v3` by default); `Router.add` any other path.
- `RequestContext.auth()` authenticates once per request; an application service token masquerades as a user of its namespace; a locked user may only log out.
- `procedure({ auth, rateLimit, input, output, endpoint }, handler)` runs authentication, rate limit, body schema, handler, response schema in that fixed order.
- `registerRoutes` in `api/index.ts` lists every route module; `isMatrixPath` tells a framework adapter which paths to forward.

Citations: `packages/server/src/http/handler.ts:79`, `packages/server/src/http/handler.ts:101`, `packages/server/src/http/router.ts:8`, `packages/server/src/http/router.ts:40`, `packages/server/src/http/router.ts:53`, `packages/server/src/http/procedure.ts:8`, `packages/server/src/http/procedure.ts:62`, `packages/server/src/http/adapters.ts:8`, `packages/server/src/http/adapters.ts:13`, `packages/server/src/api/index.ts:28`

## Connected to

- **owns:** the route table, the request context
- **owned-by:** [Homeserver](homeserver.md) (`hs.router`)
- **joins:** [auth sessions](../accounts/auth-sessions.md) for `ctx.auth()`; [client endpoints](../shared/client-endpoints.md) for the response type of a procedure
- **looks-like-but-is-not:** the federation routes authenticate by request signature inside their own module (`api/federation.ts`), not through `ctx.auth()`

## If you change this

- **Hits:** a change to `RequestContext` reaches every handler in `api/`; a change to error mapping in `dispatch` changes the status codes clients and Complement see; a new route module must be added to `registerRoutes`.
- **Does not hit:** the client SDK when a handler changes but its entry in `ClientEndpoints` does not; the database.

## Surfaces

| Surface | Role |
|---|---|
| framework adapters (`getNodeHandler`, `getFetchHandler`, ...) | call `handleRequest` |
| tests and embedding applications | call the fetch handler directly |
| every module in `api/` | registers handlers |

## See

- Source: `packages/server/src/http/handler.ts`
