---
"@katrix/client": patch
---

Security: the slashes at the end of the base URL are removed in linear time; a prepared URL (from a discovery document, or pasted by a user) could block the client before. https://github.com/k18k/katrix/issues/150
