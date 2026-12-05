---
type: object
cluster: federation
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/federation/keyring.ts
description: fetching, checking and caching other servers' signing keys
---

# Server key ring

`KeyRing` (`hs.federation.keyring`): gets the signing keys of other servers and verifies signatures made with them.

## Why this shape

Every request and event from another server is trusted only through its signature, so which key counts, and for which time, is the security boundary of federation. A key past its expiry verifies only what was signed while it was valid; a key response is accepted only when its current keys signed it.

## Shape

- `getKey(serverName, keyId, minValidUntil)` returns a verify key, fetching `/_matrix/key/v2/server` when it is unknown or expired as of that time.
- `ingestServerKeys(serverName, body)` validates and stores a key response and says whether it was accepted.
- `verifySignedBy(obj, serverName, minValidUntil?)` checks that an object carries a valid signature of that server.
- `knownKeys(serverName)` serves cached keys in notary format.

Citations: `packages/server/src/federation/keyring.ts:16`, `packages/server/src/federation/keyring.ts:26`, `packages/server/src/federation/keyring.ts:80`, `packages/server/src/federation/keyring.ts:101`, `packages/server/src/federation/keyring.ts:114`, `packages/server/src/federation/index.ts:148`, `packages/server/src/api/federation.ts:67`

## Connected to

- **owns:** table `remote_server_keys`
- **owned-by:** [federation service](federation-service.md)
- **joins:** `verifyPdu` for event signatures, and the request authentication of the federation routes
- **looks-like-but-is-not:** this server's own signing key (`server_keys`, `hs.signingKey`), and users' device keys ([device keys](../accounts/e2ee-keys.md))

## If you change this

- **Hits:** whether forged or stale-signed events and requests are accepted. Two past vulnerabilities were fixed here (issues #98 and #136, both CWE-347); read them before touching validity or acceptance.
- **Does not hit:** what this server signs.

## Surfaces

| Surface | Role |
|---|---|
| `verifyPdu` | event signatures |
| `api/federation.ts` | authenticates incoming requests; the key notary routes |

## See

- Source: `packages/server/src/federation/keyring.ts`
