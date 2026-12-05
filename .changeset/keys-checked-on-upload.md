---
"@katrix/server": patch
---

Device keys, one-time keys, fallback keys and cross-signing keys are checked against the spec's shapes when they are uploaded: a malformed one is refused with 400 (`M_BAD_JSON`, `M_INVALID_PARAM`) instead of stored and handed to other clients. A malformed cross-signing key from another server is ignored, and a to-device message whose content is not an object is dropped. https://github.com/k18k/katrix/issues/145
