---
type: object
cluster: accounts
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/core/sso.ts
description: login through OpenID Connect or OAuth 2.0 providers such as GitHub
---

# Single sign-on

`SsoService` (`hs.sso`, with the option `sso`): sends the browser to an upstream identity provider and turns the answer into a Matrix user.

## Why this shape

One upstream login serves two targets: the legacy `m.login.sso`, which ends with a login token for the client, and the server's own OAuth pages, which continue in a browser session. A provider's subject is linked to a user in `sso_identities`, so renaming the account upstream keeps the Matrix account.

## Shape

- `SsoProvider`: OpenID Connect found through `issuer`, or plain OAuth 2.0 with explicit `endpoints`; `githubProvider` is the latter, matching users by numeric GitHub ID.
- `startLogin(providerId, target)` begins an authorization code flow with PKCE; `finishLogin(providerId, params)` exchanges the code, maps the user and creates the account when the provider allows registration.
- `checkRedirectUrl` refuses client redirect URLs with schemes that run code or read data in the browser; clients not on `clientAllowlist` are confirmed by the user first (`legacyClientRedirect`).
- The provider's discovery document, token response and claims are checked, not cast.

Citations: `packages/server/src/core/sso.ts:11`, `packages/server/src/core/sso.ts:38`, `packages/server/src/core/sso.ts:53`, `packages/server/src/core/sso.ts:68`, `packages/server/src/core/sso.ts:142`, `packages/server/src/core/sso.ts:177`, `packages/server/src/core/sso.ts:228`, `packages/server/src/core/sso.ts:254`, `packages/server/src/core/sso.ts:352`, `packages/server/src/homeserver.ts:381`

## Connected to

- **owns:** table `sso_identities`
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [sessions](auth-sessions.md) (login tokens), [OAuth server](oauth-server.md), [admin service](admin-service.md) (`linkSsoIdentity`)
- **looks-like-but-is-not:** the OAuth server: SSO is the homeserver as a client of someone else's provider

## If you change this

- **Hits:** `apps/public`, whose only login is GitHub; embedding applications that link identities with `admin.linkSsoIdentity`; the redirect checks are security-relevant.
- **Does not hit:** password login.

## Surfaces

| Surface | Role |
|---|---|
| `apps/public` | GitHub login |
| `apps/dev-idp` | stands in for the provider in development |
| embedding applications | configure providers, link identities |

## See

- Source: `packages/server/src/core/sso.ts`
