---
type: object
cluster: client
universe: live
status: verified
verified: 2026-12-05, main at db89d33
entity: packages/client/src/models/room.ts
description: the client's in-memory model of a room
---

# Room, Timeline and Relations

`Room` with its `Timeline` (events in order), `RoomState` and `Relations` (edits, reactions, threads, references).

## Why this shape

The timeline is the server's order and the only order the model trusts: a gappy sync starts a new segment instead of guessing, and thread replies are ordered by their place in the timeline, not by timestamp (issue #154).

## Shape

- `Timeline`: `events` oldest first, a back-pagination token, a cap of `maxEvents`; `append`, `prepend`, `reset`.
- `Relations` indexes events by the relation they declare; `replacementFor` picks the newest valid edit, `reactions` groups annotations.
- `Room.threadSummary(rootId)` combines the server's bundled summary with replies that arrived here.
- `MatrixEvent` wraps the wire event and holds decryption status and the current edit.

Citations: `packages/client/src/models/room.ts:97`, `packages/client/src/models/room.ts:127`, `packages/client/src/models/timeline.ts:9`, `packages/client/src/models/relations.ts:44`, `packages/client/src/models/relations.ts:96`, `packages/client/src/models/relations.ts:125`, `packages/client/src/models/event.ts:44`

## Connected to

- **owns:** nothing persistent itself
- **owned-by:** [RoomSync](room-sync.md)
- **joins:** [E2EE engine](e2ee-engine.md): encrypted relations count once decrypted
- **looks-like-but-is-not:** the server's `StoredEvent` and room state

## If you change this

- **Hits:** applications that read `room.timeline`, `reactions`, `threadSummary`; `test/unit/models.test.ts`.
- **Does not hit:** what is sent to the server.

## Surfaces

| Surface | Role |
|---|---|
| applications | read rooms |
| `MatrixClient.sendThreadMessage` | uses the thread summary for its fallback reply |

## See

- Source: `packages/client/src/models/room.ts`
