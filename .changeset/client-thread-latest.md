---
"@katrix/client": patch
---

A thread's latest reply (`threadSummary().latestEvent`, and the fallback reply of `sendThreadMessage`) follows the order of the room's timeline. Of two replies with the same timestamp, the older one could be taken for the latest. https://github.com/k18k/katrix/issues/154
