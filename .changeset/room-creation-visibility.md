---
"@katrix/server": patch
---

`homeserver.rooms` has its membership methods again: `join`, `invite`, `setMembership`, `resolveRoom`, `resolveRoomIdOrAlias`, `removeGuests` and `propagateProfile`. 0.4.1 moved them to `homeserver.membership`, which broke applications written for 0.4.0; both work now. `createRoom`, `filterVisible` and `canPeek` stay on `homeserver.rooms` as well, and are also exported as functions (`createRoom(homeserver, sender, body)`). https://github.com/k18k/katrix/issues/146
