---
"@katrix/server": patch
---

Types only, and it can break code that compiles against them: `Row` is `Record<string, unknown>` instead of `Record<string, any>`, `homeserver.db` returns rows typed from the schema (and takes only the schema's model names), `ClusterAdapter.subscribe` takes the message type as a type parameter instead of `any`, and `SqliteDatabaseLike` and `PgClusterPoolLike` no longer use `any`. https://github.com/k18k/katrix/issues/128
