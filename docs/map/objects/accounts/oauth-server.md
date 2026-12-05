---
type: object
cluster: accounts
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/core/oauthserver.ts
description: the homeserver's own authorization server for the spec's OAuth 2.0 API
---

# Built-in OAuth 2.0 server

`OAuthServer` (`hs.oauthServer`, with the option `oauthServer`): the OAuth 2.0 API of the Matrix spec served by the homeserver itself, so clients such as Element X can log in without a separate authorization server.

## Why this shape

The spec moves login to OAuth; most deployments would otherwise need a second service. Flows span several requests that may reach different instances, so their short-lived state (pending authorizations, codes, device codes, browser sessions) is in the cluster key-value store, while clients and tokens are in the database.

## Shape

- Grants: authorization code with PKCE, device authorization, refresh token; dynamic client registration and token revocation.
- `checkAuthorizationRequest` validates a request into a `PendingGrant`; `approveGrant` or `denyGrant` end it; `token(params, clientId)` exchanges a code, device code or refresh token.
- Redirect URIs are validated as the spec requires (`checkRedirectUri`, `redirectUriMatches`); a login scope carries the API scope and exactly one device ID (`parseScope`).
- Every endpoint and page lives under `/_synapse/client/oauth2`; the pages are in `api/oauthserver.ts`.
- Users sign in on those pages with a password or through the providers of the `sso` option.
- `OAuthDelegation` (`core/oauth.ts`, option `oauth`) is the other way: an external authorization server, whose tokens are checked by introspection.

Citations: `packages/server/src/core/oauthserver.ts:6`, `packages/server/src/core/oauthserver.ts:32`, `packages/server/src/core/oauthserver.ts:157`, `packages/server/src/core/oauthserver.ts:234`, `packages/server/src/core/oauthserver.ts:259`, `packages/server/src/core/oauthserver.ts:366`, `packages/server/src/core/oauthserver.ts:457`, `packages/server/src/core/oauthserver.ts:553`, `packages/server/src/core/oauth.ts:39`, `packages/server/src/homeserver.ts:363`

## Connected to

- **owns:** table `oauth_clients`; tokens are rows of `access_tokens` with a client and scope
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [sessions](auth-sessions.md), which issue and refresh the tokens; [SSO](sso.md) for upstream login; [cluster adapter](../server-core/cluster-adapter.md) for flow state
- **looks-like-but-is-not:** `OAuthDelegation`, which trusts someone else's server; and the legacy `/login` API, which stays available beside it

## If you change this

- **Hits:** every client that logs in through OAuth (Element X); redirect URI or scope validation is security-relevant, and its tests are in `test/api`.
- **Does not hit:** deployments that do not set `oauthServer`: the field is null and no route answers.

## Surfaces

| Surface | Role |
|---|---|
| OAuth clients | register, authorize, exchange tokens |
| the user's browser | the login and consent pages |

## See

- Source: `packages/server/src/core/oauthserver.ts`
