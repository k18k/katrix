---
type: object
cluster: rooms
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/server/src/core/events.ts
description: an event as federation defines it and as the server keeps it
---

# Stored event (PDU)

A `PDU` is an event in federation format; a `StoredEvent` is a PDU plus where the server put it (`stream`, `snapshot`, transaction ID). Clients get a `ClientEvent`, made by `toClientEvent`.

## Why this shape

The PDU is kept exactly as signed, because its hash and signatures must keep verifying; everything the server adds (prev_content, the room ID of v12 create events) goes into `unsigned` or the wrapper.

## Shape

- `PDU`: `room_id`, `sender`, `type`, `content`, `state_key?`, `prev_events`, `auth_events`, `depth`, `origin_server_ts`, hashes, signatures, `unsigned`.
- `StoredEvent`: `pdu`, `stream`, `snapshot` (the state after it), `txnId`/`txnToken` for the sender's transaction, `gap`.
- An `Outlier` is a PDU known but not in the timeline: state fetched over federation, a rejected or soft-failed event.
- `roomVersionFeatures(version)` answers how a room version differs (event ID format, redaction rules, v12 create events).
- `stateKey(type, key)` is the string `type\0key` that state maps are keyed by.

Citations: `packages/server/src/core/events.ts:7`, `packages/server/src/core/events.ts:27`, `packages/server/src/core/events.ts:55`, `packages/server/src/core/events.ts:190`, `packages/server/src/core/events.ts:210`, `packages/server/src/core/events.ts:249`, `packages/server/src/core/rooms.ts:25`, `packages/server/src/core/rooms.ts:44`

## Connected to

- **owns:** nothing; it is the unit everything else stores, sends and shows
- **owned-by:** [room service](room-service.md) (table `events`, `outliers`)
- **joins:** [room state](room-state.md) through `snapshot`; [stream positions](../server-core/stream-positions.md) through `stream`
- **looks-like-but-is-not:** `ClientEvent` in `@katrix/shared` is the wire shape for clients; the client SDK's `MatrixEvent` is its own model

## If you change this

- **Hits:** a field added to what is stored changes `rowToStored`, the `events` table and every formatter; anything that alters a PDU's signed fields breaks signature checks on other servers.
- **Does not hit:** the client's `MatrixEvent`, unless `toClientEvent`'s output changes.

## Surfaces

| Surface | Role |
|---|---|
| federation | sends and verifies PDUs |
| `/sync`, `/messages`, `/context` | format stored events for a viewer |
| push rules | are evaluated on the PDU |

## See

- Source: `packages/server/src/core/events.ts`
