---
type: object
cluster: shared
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/shared/src/m.ts
description: the Matrix identifiers (m.room.member, ...) as one frozen object
---

# M and UNSTABLE

`M` holds the spec's namespaced identifiers and `UNSTABLE` the unstable and vendor ones, as nested frozen objects: `M.ROOM.MEMBER` is `"m.room.member"`.

## Why this shape

A mistyped identifier string is a silent bug: the event type simply never matches. Named constants make it a compile error, and one object shared by server and client means both mean the same string.

## Shape

- Keys follow the identifier: `m.login.msisdn` is `M.LOGIN.MSISDN`.
- Where an identifier is also the prefix of others it is `_`: `M.SPACE._` is `"m.space"`, `M.SPACE.CHILD` is `"m.space.child"`.
- Push rule IDs keep their leading dot: `M.RULE.MASTER` is `".m.rule.master"`.
- Both objects are deeply frozen and exported from `@katrix/server` too, for applications.

Citations: `packages/shared/src/m.ts:1`, `packages/shared/src/m.ts:15`, `packages/shared/src/m.ts:144`, `packages/shared/src/index.ts:12`, `packages/server/src/index.ts:13`

## Connected to

- **owns:** nothing
- **owned-by:** `@katrix/shared`
- **joins:** every module that names an event type, login type or capability
- **looks-like-but-is-not:** the event content types (`events.ts` in the same package), which say what an event of a type contains

## If you change this

- **Hits:** a renamed key is a compile error at every use in both packages, and breaks applications that import `M`; a changed value changes the wire.
- **Does not hit:** anything, when a new identifier is added.

## Surfaces

| Surface | Role |
|---|---|
| server and client code | everywhere |
| embedding applications | import `M` from `@katrix/server` |

## See

- Source: `packages/shared/src/m.ts`
