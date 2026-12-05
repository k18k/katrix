---
"@katrix/server": patch
---

Breaking for code that calls the room service directly: `homeserver.rooms.createRoom`, `homeserver.rooms.filterVisible` and `homeserver.rooms.canPeek` became functions exported by the package, which take the homeserver first: `createRoom(homeserver, sender, body)`, `filterVisible(homeserver, userId, roomId, events)`, `canPeek(homeserver, roomId, userId)`. Behaviour is unchanged. https://github.com/k18k/katrix/issues/131
