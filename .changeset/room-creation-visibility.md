---
"@katrix/server": patch
---

Breaking for code that calls the room service directly: `homeserver.rooms.createRoom`, `homeserver.rooms.filterVisible` and `homeserver.rooms.canPeek` are gone. Room creation and history visibility moved out of `RoomService` into their own modules, which the package does not export. Behaviour is unchanged. https://github.com/k18k/katrix/issues/131
