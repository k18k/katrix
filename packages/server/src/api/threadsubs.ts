import { filterVisible } from "#core/visibility.ts";
import { isObject, M } from "@katrix/shared";
import { MatrixError, errors } from "#core/errors.ts";
import type { Homeserver } from "#homeserver.ts";
import type { WhereClause } from "#storage/types.ts";
import type { RequestContext, Router } from "#http/router.ts";
import { procedure } from "#http/procedure.ts";

// MSC4306: thread subscriptions. A subscription is either manual or "automatic" (made by a
// client in reaction to an event in the thread). Unsubscribing records the stream position so
// that automatic subscriptions caused by older events cannot silently resubscribe the user.

const VERSIONS = ["unstable/io.element.msc4306"];

const notInThread = () => new MatrixError(400, "IO.ELEMENT.MSC4306.M_NOT_IN_THREAD", "Event is not in this thread");
const conflicting = () =>
  new MatrixError(409, "IO.ELEMENT.MSC4306.M_CONFLICTING_UNSUBSCRIPTION", "The thread was unsubscribed after this event");

function key(userId: string, roomId: string, threadId: string) {
  return [
    { field: "user_id", value: userId },
    { field: "room_id", value: roomId },
    { field: "thread_id", value: threadId },
  ];
}

/** Whether the user is subscribed to a thread: true, false (explicitly unsubscribed or never subscribed). */
export async function isSubscribed(hs: Homeserver, userId: string, roomId: string, threadId: string) {
  const row = await hs.db.findOne("thread_subscriptions", key(userId, roomId, threadId));
  return !!row?.subscribed;
}

async function visibleEvent(ctx: RequestContext, userId: string, roomId: string, eventId: string) {
  const ev = await ctx.hs.rooms.getEvent(eventId);
  if (!ev || ev.pdu.room_id !== roomId) return null;
  const [visible] = await filterVisible(ctx.hs, userId, roomId, [ev]);
  return visible ?? null;
}

async function threadRoot(ctx: RequestContext, userId: string) {
  const { roomId, threadId } = ctx.params;
  const root = await visibleEvent(ctx, userId, roomId, threadId);
  if (!root) throw errors.notFound("Unknown thread root");
  return root;
}

export function registerThreadSubscriptionRoutes(r: Router) {
  const path = "/rooms/:roomId/thread/:threadId/subscription";

  r.client(
    "GET",
    path,
    procedure({
      auth: "user",
      handler: async (ctx) => {
        const s = ctx.session;
        await threadRoot(ctx, s.userId);
        const row = await ctx.hs.db.findOne("thread_subscriptions", key(s.userId, ctx.params.roomId, ctx.params.threadId));
        if (!row?.subscribed) throw errors.notFound("Not subscribed to this thread");
        return { automatic: !!row.automatic };
      },
    }),
    VERSIONS,
  );

  r.client(
    "PUT",
    path,
    procedure({
      auth: "user",
      handler: async (ctx) => {
        const s = ctx.session;
        const hs = ctx.hs;
        const { roomId, threadId } = ctx.params;
        await threadRoot(ctx, s.userId);
        const body = await ctx.json();
        const cause = isObject(body) ? body.automatic : undefined;
        if (cause !== undefined && typeof cause !== "string") throw errors.badJson("automatic must be an event ID");
        let causeStream: number | null = null;
        if (typeof cause === "string") {
          const ev = await visibleEvent(ctx, s.userId, roomId, cause);
          const rel = ev?.pdu.content?.[M.RELATES_TO];
          if (!ev || !isObject(rel) || rel.rel_type !== M.THREAD || rel.event_id !== threadId) throw notInThread();
          causeStream = ev.stream;
        }
        await hs.cluster.lock(`threadsub:${s.userId}:${roomId}:${threadId}`, async () => {
          const row = await hs.db.findOne("thread_subscriptions", key(s.userId, roomId, threadId));
          if (causeStream !== null) {
            if (row && row.unsubscribed_after !== null && causeStream <= row.unsubscribed_after) throw conflicting();
            // An automatic subscription never downgrades an existing one.
            if (row?.subscribed) return;
          } else if (row?.subscribed && !row.automatic) return;
          await hs.streams.write((stream) =>
            hs.db.upsert("thread_subscriptions", {
              user_id: s.userId,
              room_id: roomId,
              thread_id: threadId,
              subscribed: true,
              automatic: causeStream !== null,
              unsubscribed_after: row?.unsubscribed_after ?? null,
              stream,
            }),
          );
        });
        hs.notifier.notify([s.userId]);
        return {};
      },
    }),
    VERSIONS,
  );

  r.client(
    "DELETE",
    path,
    procedure({
      auth: "user",
      handler: async (ctx) => {
        const s = ctx.session;
        const hs = ctx.hs;
        const { roomId, threadId } = ctx.params;
        await threadRoot(ctx, s.userId);
        await hs.cluster.lock(`threadsub:${s.userId}:${roomId}:${threadId}`, async () => {
          const row = await hs.db.findOne("thread_subscriptions", key(s.userId, roomId, threadId));
          if (!row?.subscribed) return;
          const position = await hs.streams.position();
          await hs.streams.write((stream) =>
            hs.db.upsert("thread_subscriptions", {
              user_id: s.userId,
              room_id: roomId,
              thread_id: threadId,
              subscribed: false,
              automatic: false,
              unsubscribed_after: position,
              stream,
            }),
          );
        });
        hs.notifier.notify([s.userId]);
        return {};
      },
    }),
    VERSIONS,
  );
}

/** MSC4308 sliding sync extension: subscription changes in (since, to]. */
export async function threadSubscriptionsExtension(
  hs: Homeserver,
  userId: string,
  ext: Record<string, unknown>,
  since: number | null,
  to: number,
) {
  const limit = Math.min(Math.max(Number(ext.limit ?? 100) || 100, 1), 1000);
  const where: WhereClause[] = [{ field: "user_id", value: userId }];
  if (since !== null) where.push({ field: "stream", operator: "gt", value: since });
  const rows = (await hs.db.findMany("thread_subscriptions", { where }))
    .filter((r) => r.stream <= to && (since !== null || r.subscribed))
    .sort((a, b) => b.stream - a.stream);
  /** By room and thread. */
  type Changes = Record<string, Record<string, { automatic?: boolean; bump_stamp: number }>>;
  const subscribed: Changes = {};
  const unsubscribed: Changes = {};
  for (const row of rows.slice(0, limit)) {
    if (row.subscribed) (subscribed[row.room_id] ??= {})[row.thread_id] = { automatic: !!row.automatic, bump_stamp: row.stream };
    else (unsubscribed[row.room_id] ??= {})[row.thread_id] = { bump_stamp: row.stream };
  }
  return {
    ...(Object.keys(subscribed).length ? { subscribed } : {}),
    ...(Object.keys(unsubscribed).length ? { unsubscribed } : {}),
    ...(rows.length > limit ? { prev_batch: String(rows[limit - 1].stream) } : {}),
  };
}
