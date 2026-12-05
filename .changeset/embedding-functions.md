---
"@katrix/server": patch
---

New on `homeserver.admin`, for applications that embed the homeserver and did these by hand: `setAccountData` and `getAccountData` (instead of writing `account_data` rows with a stream position), `linkSsoIdentity` (instead of writing `sso_identities` rows) and `removePassword` (instead of SQL on the users table; of concurrent calls exactly one reports the removal and signs the devices out).
