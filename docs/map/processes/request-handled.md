---
type: process
status: verified
verified: 2026-12-05, main at db89d33
description: a web Request is routed, authenticated, checked and answered
consumes: [../objects/accounts/auth-sessions.md, ../objects/shared/client-endpoints.md]
produces: []
---

# A request is handled

Any HTTP request to the homeserver becomes one handler call with a context, and its result or error becomes a response.

## Input → Movement → Output

Input: a web-standard `Request` from a framework adapter. Movement: match the route, build the context, run the handler (through `procedure`: authentication, rate limit, body schema, handler, response schema). Output: a `Response`.

## Why this shape

The order inside a procedure is fixed so that a request without credentials is refused before its body is parsed, and a rate-limited caller costs nothing. Errors are mapped in one place so every route answers failures the same way.

## Steps

1. A framework adapter forwards the paths `isMatrixPath` names. `packages/server/src/http/adapters.ts:8`
2. `handleRequest` calls `dispatch`, which waits for `hs.ready` and matches the route. `packages/server/src/http/handler.ts:79`, `packages/server/src/http/handler.ts:101`
3. The context reads the body and authenticates only when asked. `packages/server/src/http/handler.ts:136`
4. A procedure runs its steps in order and checks the handler's result against the endpoint's response type at compile time. `packages/server/src/http/procedure.ts:8`, `packages/server/src/http/procedure.ts:62`
5. A `MatrixError` becomes its status and code; a network error 502; anything else is logged and becomes 500. `packages/server/src/http/handler.ts:101`

## If you change this

- **Hits:** every route's behaviour on errors, authentication and rate limits.
- **Does not hit:** federation's request signatures, which its own routes check.

## Surfaces

| Surface | Role |
|---|---|
| framework adapters, tests | call the handler |

## See

- Objects: [HTTP request layer](../objects/server-core/http-requests.md), [sessions](../objects/accounts/auth-sessions.md)
- Source: `packages/server/src/http/handler.ts`
