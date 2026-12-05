# Progress

State on 2026-12-05, end of day. Newest first.

## Decided today

- **/sync is to go to per-user inboxes, if the cluster case holds up (see below).** A proof of concept (branch `inbox-poc`, option `inbox`, not merged) writes one row per local member when an event is stored and lets `/sync` return the user's rows. Same k6 scenario, SQLite, server on a Mac, inbox against the current sync:

  | Run | Inbox: delivery p50 / p95 | Current: delivery p50 / p95 |
  |---|---|---|
  | 50 messages/s | 7 ms / 15 ms | 8 ms / 17 ms |
  | 150 messages/s | 4 ms / 15 ms | 650 ms / 1.3 s |
  | 50 messages/s on slow cores | 0.47 s / 4.8 s | 10.9 s / 17.2 s |

  **On GitHub's runner the picture is mixed** (run 47533321875 for the branch, run 47527938535 for the code without inboxes; one run each, and runs there vary):

  | Setup | Inbox: delivery p50 / p95 | Current: delivery p50 / p95 |
  |---|---|---|
  | SQLite | 0.69 s / 1.0 s | 1.2 s / 1.9 s |
  | Postgres, no cluster | 0.60 s / 2.0 s | 0.83 s / 1.2 s |
  | Postgres cluster, 1 node | 2.0 s / 6.2 s (thresholds crossed, 98% sent) | 1.4 s / 1.8 s |
  | Postgres cluster, 2 nodes | 7.6 s / 17.1 s (thresholds crossed, 75% sent) | 1.7 s / 2.6 s |

  So the inbox is faster on SQLite and slower on a Postgres cluster as the proof of concept stands. Not yet looked into; the likely causes are that in a cluster every sync still makes its other per-user reads, and the inbox adds writes (rows per member, the state copy on every join) under the cluster's locks. The direction is only settled once the cluster case is understood.
- **#138 (sync rewrite after Synapse) is dropped** for the inbox design. Its trial (shared room reads, kept unread counts; branch `sync-138-trial`) used about 16% less CPU but did not improve delivery under load.
- **The public API does not break.** Applications such as Vatro call `homeserver.rooms`, `.auth`, `.admin`, `.db` and `.streams`; `packages/server/test/api/embedding.test.ts` pins what they use.

## Next: the inbox for real (several days of work, not started)

The proof of concept leaves out, and the real thing needs:
1. Unread counts that survive a restart and are right on several nodes (they are kept in memory per process now).
2. Threads (counts per thread), leaves and bans, redaction of events already delivered, backfill.
3. The other per-user streams in the inbox as well (account data, to-device, receipts, presence, device lists), so a sync is one read on Postgres clusters too.
4. Rooms joined over federation and partial state; history visibility when a user joins (what they may see of the past).
5. Migration: filling inboxes for existing rooms, and what `/notifications` reads once the notification rows are gone.
6. Complement must stay green; then the load test on GitHub for all four setups.

## Done today (merged into main)

- #128: database rows are typed from the schema; no `any` left apart from two marked exceptions.
- #144: `memoryAdapter` no longer matches unset fields in range filters. #145: uploaded keys and to-device content are checked.
- #146: `homeserver.rooms.join`, `invite`, `createRoom` and the others are back; new `admin.setAccountData`, `getAccountData`, `linkSsoIdentity`, `removePassword`.
- #148, #149, #150: three client security fixes from code scanning (prototype pollution, two quadratic regexes).
- #131 (partly): `core/rooms.ts` and `client.ts` are smaller; the rest is described in the issue.
- #120: CI keeps server debug logs of failing Complement tests.

## Open

- **A client test fails about half the time:** "edits, reactions, replies and threads" in `packages/client/test/integration/rooms-model.test.ts`, at the head merged today. Whether it also failed before today's changes is not known. Look at this first.
- Code scanning: 22 alerts left (paths from the command line in development scripts, HMAC-SHA1 that TURN and Synapse's registration protocol require, test code). Each needs a dismissal with its reason, or a fix.
- PR #141 (`@msecrets/cli` 5): two checks fail.
- #147: shrink what `@katrix/server` exports. #131 and #120: see their last comments.
- `.claude/skills/icm-architect` (the ICM skill, MIT, from github.com/RinDig/icm-architect) is in the repository but has not been applied: its restructure mode starts with an audit and a migration map to approve, which was not done today.
