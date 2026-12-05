---
"@katrix/client": patch
---

Security: the padding of a key backup's public key is removed in linear time. The regex used before took quadratic time on a prepared key, so a homeserver could block the client. https://github.com/k18k/katrix/issues/149
