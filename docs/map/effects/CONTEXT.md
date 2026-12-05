# Change-impact index: which cards to open before a change

Find the change, open the cards. This file copies nothing from them; if it and a card disagree, fix the card.

| If you are changing | Open first | Then |
|---|---|---|
| how an event is checked or stored | [An event is stored](../processes/event-stored.md) | [room service](../objects/rooms/room-service.md), [room caches](../objects/rooms/room-caches.md), [stream positions](../objects/server-core/stream-positions.md) |
| anything `/sync` returns or reads | [A sync is answered](../processes/sync-answered.md) | [/sync](../objects/sync/sync-v3.md), [change tracker](../objects/sync/change-tracker.md), [client endpoints](../objects/shared/client-endpoints.md) |
| a table or a field | [database and schema](../objects/server-core/database.md) | [change tracker](../objects/sync/change-tracker.md) if `/sync` reads it; [room state](../objects/rooms/room-state.md) for the state tables |
| a write that clients must see | [stream positions](../objects/server-core/stream-positions.md) | [notifier](../objects/sync/notifier.md) |
| a method on `hs.rooms`, `hs.auth` or `hs.admin` | [Homeserver](../objects/server-core/homeserver.md) | [room service](../objects/rooms/room-service.md), [sessions](../objects/accounts/auth-sessions.md), [admin service](../objects/accounts/admin-service.md) |
| a route, its authentication or its errors | [A request is handled](../processes/request-handled.md) | [HTTP request layer](../objects/server-core/http-requests.md) |
| a request or response type of the Client-Server API | [client endpoints](../objects/shared/client-endpoints.md) | [HTTP API of the client](../objects/client/http-api.md) |
| locks, sequences or messages between instances | [cluster adapter](../objects/server-core/cluster-adapter.md) | [stream positions](../objects/server-core/stream-positions.md), [room caches](../objects/rooms/room-caches.md) |
| push rules or unread counts | [push](../objects/sync/push.md) | [An event is stored](../processes/event-stored.md) |
| joins, invites, leaves | [membership](../objects/rooms/membership.md) | [federation service](../objects/federation/federation-service.md) |
| what other servers send or receive | [federation service](../objects/federation/federation-service.md) | [stored event](../objects/rooms/stored-event.md) |
| what an application sees after a sync in the client | [A sync round in the client](../processes/client-sync-round.md) | [RoomSync](../objects/client/room-sync.md), [room models](../objects/client/room-model.md) |
| client encryption or its stored keys | [E2EE engine](../objects/client/e2ee-engine.md) | [A sync round in the client](../processes/client-sync-round.md) |
| a public method of `MatrixClient` | [MatrixClient](../objects/client/matrix-client.md) | |
| the inbox proof of concept | [inbox](../objects/sync/inbox.md) | [push](../objects/sync/push.md), [/sync](../objects/sync/sync-v3.md) |
| versions, changesets, publishing | [A release](../processes/release.md) | |

## What points in from outside the tree

Nothing in the repository names these, so they break silently:

- **Embedding applications** (Vatro, `k18k/pbks`) call `homeserver.auth`, `.rooms`, `.admin`, `.db`, `.streams` and import from the package root. `packages/server/test/api/embedding.test.ts` pins what one of them uses. Cards: [Homeserver](../objects/server-core/homeserver.md), [admin service](../objects/accounts/admin-service.md).
- **Installs from GitHub** point at the `server` and `client` branches and their version tags. Card: [A release](../processes/release.md).
- **README badges** read the `loadtest-results` branch and the Complement badge data that CI publishes.
- **Other Matrix servers and clients** depend on the wire formats: Complement, the Synapse interop job and the crypto interop tests stand in for them.

Not asked of the owner yet: scheduled jobs, deployments or other repositories that name paths in this one. Add them here when known.
