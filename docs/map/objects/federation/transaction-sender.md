---
type: object
cluster: federation
universe: live
status: verified
verified: 2026-12-05, main at 8732c68
entity: packages/server/src/federation/sender.ts
description: the per-destination outbound queue with backoff
---

# Transaction sender

`TransactionSender` (`hs.federation.sender`): queues events and EDUs for other servers in the database and sends them as transactions, one destination at a time.

## Why this shape

The queue is a table, so any instance can enqueue and nothing is lost in a restart. One instance at a time sends to a destination (a cluster lock), which keeps a destination's events in order. A server that is down must not hold up the others, so each destination backs off on its own.

## Shape

- `sendPdu(destinations, pdu)` and `sendEdu(destinations, type, content, durable)` write rows to `federation_outbox` and schedule a flush.
- A flush sends at most 50 PDUs and 100 EDUs per transaction, oldest first, and deletes what was accepted.
- On failure the destination's retry time grows by half each time, capped at 10 s for the first ten failures and at an hour after that (`destination_status`); ephemeral EDUs (typing, presence) are dropped instead of retried.
- A sweep every 30 s picks up destinations with rows left, for example after a restart.

Citations: `packages/server/src/federation/sender.ts:19`, `packages/server/src/federation/sender.ts:41`, `packages/server/src/federation/sender.ts:46`, `packages/server/src/federation/sender.ts:50`, `packages/server/src/federation/sender.ts:54`, `packages/server/src/federation/sender.ts:76`, `packages/server/src/federation/index.ts:212`

## Connected to

- **owns:** tables `federation_outbox`, `destination_status`
- **owned-by:** [federation service](federation-service.md)
- **joins:** [cluster adapter](../server-core/cluster-adapter.md) for the outbox sequence and the per-destination lock
- **looks-like-but-is-not:** `FederationClient` (`federation/client.ts`), which signs and sends one request; and the application service outbox (`appservice_outbox`)

## If you change this

- **Hits:** how fast and in what order other servers get this server's events; Complement tests that wait for delivery (issue #120 was such a wait).
- **Does not hit:** receiving from other servers.

## Surfaces

| Surface | Role |
|---|---|
| `onLocalEvent`, the EDU senders | enqueue |
| other homeservers | receive the transactions |

## See

- Source: `packages/server/src/federation/sender.ts`
