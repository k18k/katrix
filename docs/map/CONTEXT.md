# How to walk and keep the map

One job: answer "what is this" and "what else moves" without reading the tree.

## Walking it

1. From [AGENTS.md](AGENTS.md), pick the cluster or process by the question.
2. Open the cluster's `_index.md` (one line per card with its status), then one card. Do not read a whole cluster.
3. Follow a card's `See` to the source file. The card's **If you change this** is first-order only: open the cards it names for the next step.

## Universes and statuses

| Universe | Meaning |
|---|---|
| live | in force; build on it |
| leftover | present but not the main path; touch only when that path is the task |
| ghost | named but not wired; do not build on it (none in this map so far) |

| Status | Meaning |
|---|---|
| verified | every citation was checked against the source at the commit in `verified:` |
| stub | only the owning file is known; read the source |
| stale | the source moved on; trust the card's why, not its line numbers |

## Keeping it current

- A change that moves what a card cites updates the card and its `verified:` line in the same commit. Line numbers drift first; `path:line` is where to start looking, the named function is the claim.
- After adding or changing cards, rebuild the indexes and check the links, from the repository root:
  `python3 -I .claude/skills/icm-architect/scripts/index.py docs/map/objects/server-core docs/map/objects/rooms docs/map/objects/sync docs/map/objects/accounts docs/map/objects/federation docs/map/objects/client docs/map/objects/shared docs/map/processes`
  `python3 -I .claude/skills/icm-architect/scripts/links.py .`
- `_index.md` files are generated; never edit them by hand.

## Broken on purpose

The method copies its scripts into a `_tools/` folder of the workspace. Here they are run from the skill's folder instead: a second copy would be one more thing to keep in step, and the scripts take paths from the command line, which the repository's code scanning reports for every copy.

## What is not mapped

`apps/`, the test harnesses under `packages/server/{complement,interop,loadtest}`, the audit bot, VoIP, media, spaces, search, application services, key backup and the client's verification, cross-signing and calls have no card. A new card starts as a copy of a template with `status: stub`.
