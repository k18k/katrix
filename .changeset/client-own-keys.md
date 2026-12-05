---
"@katrix/client": patch
---

Security: user and device IDs from the server no longer reach `Object.prototype` when the client claims one-time keys or sends to-device messages (prototype pollution through an ID of `__proto__`). https://github.com/k18k/katrix/issues/148
