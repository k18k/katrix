---
"@katrix/server": patch
---

`memoryAdapter`: `lt`, `lte`, `gt` and `gte` no longer match a field that is not set, as in the SQL adapters; before, `null` compared as 0. `adapterConformance` checks this for every adapter, and `CONFORMANCE_SCHEMA` gained a nullable number field (`rank`) for it. https://github.com/k18k/katrix/issues/144
