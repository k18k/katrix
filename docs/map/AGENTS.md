# Map of Katrix: what the parts are and what moves when one changes

A map of the source tree for whoever edits it next. The source is the truth; the cards cite it and never replace it.

## Where things live

| Folder | What it holds |
|---|---|
| [`objects/`](objects/CONTEXT.md) | one card per noun (a service, a table group, a type), in clusters |
| `processes/` | one card per movement that really runs, listed in [`processes/_index.md`](processes/_index.md) |
| [`effects/`](effects/CONTEXT.md) | "I am changing X": which cards to open first |
| [`CONTEXT.md`](CONTEXT.md) | how to walk the map, what the statuses mean, how to keep it current |
| [`_meta/schema.md`](_meta/schema.md) | the card types and their fields |
| `_templates/` | blank cards: a new card is a copy |

## Route by the question

| If | Go to |
|---|---|
| what is X, and why is it built that way | the cluster's `_index.md` under `objects/`, then one card |
| what happens when an event is sent, a sync is answered, a request arrives, a release is made | `processes/` |
| I am about to change X | [effects/CONTEXT.md](effects/CONTEXT.md) |
| a card and the code disagree | the code wins: fix the card and its `verified` line |

## Names that collide

- **Event:** a `PDU` is the signed federation form, a `StoredEvent` is the server's row, a `ClientEvent` is the wire form for clients, and `MatrixEvent` is the client SDK's model.
- **Inbox:** `user_inbox_events` is the per-user sync inbox (a proof of concept, off by default); `to_device` is what the spec calls a device's inbox.
- **Sync:** `/sync` (v3) and sliding sync are two endpoints of the server; `RoomSync` and `SyncV3Transport` are the client's side.
- **Admin:** `hs.admin` is functions; the admin room is commands sent as messages; `/_synapse/admin` is HTTP routes over the same functions.
- **Cluster:** the cluster adapter coordinates instances; a card's `cluster:` is only the folder it is filed in.
