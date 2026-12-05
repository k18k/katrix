# Card types of the map and their fields

Two types, closed. A new kind of card needs a line here first.

| Type | Lives in | Template | Required frontmatter |
|---|---|---|---|
| `object` | `objects/<cluster>/` | [object.md](../_templates/object.md) | `type`, `cluster`, `universe`, `status`, `entity`, `description`; `verified` when the status is `verified` |
| `process` | `processes/` | [process.md](../_templates/process.md) | `type`, `status`, `description`, `consumes`, `produces`; `verified` when the status is `verified` |

- `cluster` is one of `server-core`, `rooms`, `sync`, `accounts`, `federation`, `client`, `shared`.
- `universe` is `live`, `leftover` or `ghost`; `status` is `verified`, `stub` or `stale` (both explained in [CONTEXT.md](../CONTEXT.md)).
- `entity` is the path of the file that owns the noun, from the repository root.
- `verified` is a date and the commit the citations were checked at.
- `consumes` and `produces` are links to object cards.
- File names are kebab-case. Citations are backticked `path:line` from the repository root.
