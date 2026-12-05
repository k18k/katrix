# Katrix: where things live and where to go

Katrix is an npm workspace: a Matrix homeserver as a Node.js library, a client SDK, and private apps built on them. The two packages are released together with one version, to the `server` and `client` branches on GitHub, not to the npm registry.

## Where things live

| Folder | What it holds |
|---|---|
| [`packages/server`](packages/server/README.md) | `@katrix/server`, the homeserver library: `src/`, `test/`, and its harnesses `complement/`, `interop/`, `loadtest/` |
| [`packages/client`](packages/client/README.md) | `@katrix/client`, the client SDK |
| [`packages/shared`](packages/shared/README.md) | `@katrix/shared` (private): the spec types of events and endpoints and portable helpers, built into both packages |
| [`apps/public`](apps/public/README.md), [`apps/dev-idp`](apps/dev-idp/README.md) | private apps built on the packages; not versioned |
| `.changeset/` | release notes waiting for the next release |
| `scripts/release-github.ts` | pushes each build to its branch with a tag per version |
| [`docs/rules.md`](docs/rules.md) | the rules every change follows |
| [`docs/map/`](docs/map/AGENTS.md) | a map of the source: what each part is, why, and what a change to it hits |
| `.github/workflows/` | CI (with Complement), the load test, the release |

## Route by the task

| If | Go to |
|---|---|
| changing any code | [docs/rules.md](docs/rules.md), then the package's README |
| you found a bug or a vulnerability | [docs/rules.md](docs/rules.md): an issue first, then one commit per finding |
| users will notice the change | [docs/rules.md](docs/rules.md): a changeset in the same commit |
| what a part is, or what a change would hit | [docs/map/AGENTS.md](docs/map/AGENTS.md), then its change-impact index |
| running or checking things | the commands in the root [README.md](README.md) |
| developing, releasing, Complement, the load test | [packages/server/README.md](packages/server/README.md), under Development |
| what an application may call on the homeserver | [packages/server/README.md](packages/server/README.md), under Administration; `packages/server/test/api/embedding.test.ts` pins it |
| asked what is open or decided | the open issues of k18k/katrix (`gh issue list`); no file holds the state |

## The one rule

What applications call on the packages does not break: add to the API instead.

`CLAUDE.md` points here and at `docs/rules.md`, two lines instead of the one the method asks for, so that Claude Code always has the rules loaded and not only this table.
