---
"@katrix/server": patch
---

The homeserver's internal services (`homeserver.notifier`, `.keys`, `.push`, `.federation` and the others besides `auth`, `rooms` and `admin`), the `schema` export and `parseAppServiceRegistration` are marked `@internal` in the types: they may change in any release. Nothing is removed, and `homeserver.db` and `homeserver.streams` stay. The README says what applications may rely on. https://github.com/k18k/katrix/issues/147
