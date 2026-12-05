---
type: object
cluster: federation
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/federation/index.ts
description: hs.federation: receiving and sending events and EDUs between servers
---

# Federation service

`FederationService` (`hs.federation`): receives transactions from other servers, sends local events and EDUs to them, and makes the requests a join, backfill or key query needs.

## Why this shape

Other servers are not trusted: every received PDU is verified (`verifyPdu`) and then authorised by the room service, and missing predecessors are fetched before an event is accepted. Sending is queued per destination with backoff, so one dead server does not delay the others.

## Shape

- Receiving: `receiveTransaction` handles each PDU (`handlePdu`, which fetches missing predecessors or state) and each EDU (`handleEdu`: typing, receipts, presence, device lists, to-device).
- Sending: `onLocalEvent(pdu, state)` queues an event for the servers in the room; `sendEduToRooms`, `onDeviceListChange`, `sendToDevice` for EDUs.
- Requests: `joinRemoteRoom`, `leaveRemoteRoom`, `knockRemoteRoom`, `sendInvite`, `backfill`, `queryKeys`, `claimKeys`, `fetchMedia`.
- `serversInRoom(state)` is who gets a room's traffic, after server ACLs.

Citations: `packages/server/src/federation/index.ts:73`, `packages/server/src/federation/index.ts:136`, `packages/server/src/federation/index.ts:201`, `packages/server/src/federation/index.ts:327`, `packages/server/src/federation/index.ts:435`, `packages/server/src/federation/index.ts:874`, `packages/server/src/federation/index.ts:1151`, `packages/server/src/federation/index.ts:177`

## Connected to

- **owns:** tables `federation_outbox`, `destination_status`, `remote_server_keys`, the remote device caches
- **owned-by:** [Homeserver](../server-core/homeserver.md)
- **joins:** [room service](../rooms/room-service.md) (`persistEvent`), [membership](../rooms/membership.md)
- **looks-like-but-is-not:** `api/federation.ts`, the Server-Server HTTP routes that call into this service

## If you change this

- **Hits:** anything in the receive path changes which remote events are accepted, which Complement and the Synapse interop test check; a change to `toFederationPdu` or event IDs breaks signatures on other servers.
- **Does not hit:** single-server deployments with `federation: { enabled: false }`.

## Surfaces

| Surface | Role |
|---|---|
| other homeservers | send and receive |
| `storeEvent` | `onLocalEvent` |
| membership | remote joins and invites |

## See

- Source: `packages/server/src/federation/index.ts`
