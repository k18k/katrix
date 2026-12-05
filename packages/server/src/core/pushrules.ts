import { defaultPushRules, isObject, M, PUSH_RULE_KINDS } from "@katrix/shared";
import { CLUSTER_RESYNC } from "#core/cluster.ts";
import type { Homeserver } from "#homeserver.ts";

export type Rule = Record<string, unknown>;
export type Ruleset = Record<string, Rule[]>;

export const KINDS: readonly string[] = PUSH_RULE_KINDS;

export function defaultRules(userId: string) {
  return defaultPushRules(userId);
}

/** Serialise read-modify-write cycles on a user's push rules (cluster-wide). */
export function withRulesLock<T>(hs: Homeserver, userId: string, fn: () => Promise<T>) {
  return hs.cluster.lock(`pushrules:${userId}`, () => {
    cacheFor(hs).delete(userId);
    return fn();
  });
}

const rulesCache = new WeakMap<Homeserver, Map<string, Ruleset>>();

function cacheFor(hs: Homeserver) {
  let c = rulesCache.get(hs);
  if (!c) {
    const cache = new Map<string, Ruleset>();
    rulesCache.set(hs, (c = cache));
    hs.cluster.subscribe("pushrules", (msg: { from: string; userId: string }) => {
      if (msg?.from !== hs.instanceId) cache.delete(msg.userId);
    });
    hs.cluster.subscribe(CLUSTER_RESYNC, () => cache.clear());
  }
  return c;
}

/** A user's push rules, as a copy the caller may change. */
export async function loadRules(hs: Homeserver, userId: string) {
  return structuredClone(await readOnlyRules(hs, userId));
}

/**
 * A user's push rules, shared and frozen: for callers that only read them.
 *
 * https://github.com/k18k/katrix/issues/41: push evaluation copied every
 * member's rules for every message, about 6% of the CPU under load, though it only reads them.
 * The cached rulesets are deep-frozen, so a caller that tries to change one fails loudly instead
 * of changing everyone's.
 */
export async function readOnlyRules(hs: Homeserver, userId: string) {
  const cached = cacheFor(hs).get(userId);
  if (cached) return cached;
  const rules = deepFreeze(await readRules(hs, userId));
  const cache = cacheFor(hs);
  if (cache.size > 5000) cache.clear();
  cache.set(userId, rules);
  return rules;
}

function deepFreeze<T>(value: T) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const isRules = (value: unknown): value is Rule[] => Array.isArray(value) && value.every(isObject);

/** The ruleset the user saved (the kinds whose rules are lists of rules), or null when they saved none. */
async function storedRules(hs: Homeserver, userId: string) {
  const row = await hs.db.findOne("account_data", [
    { field: "user_id", value: userId },
    { field: "room_id", value: "" },
    { field: "type", value: M.PUSH_RULES },
  ]);
  const stored = row?.content.global;
  if (!isObject(stored)) return null;
  const rules: Ruleset = {};
  for (const [kind, list] of Object.entries(stored)) if (isRules(list)) rules[kind] = list;
  return rules;
}

async function readRules(hs: Homeserver, userId: string) {
  const defaults = defaultRules(userId);
  const rules = await storedRules(hs, userId);
  if (!rules) return defaults;
  // Rulesets saved before a kind existed gain that kind's default rules.
  for (const kind of KINDS) rules[kind] ??= defaults[kind];
  return rules;
}

export async function saveRules(hs: Homeserver, userId: string, rules: Ruleset) {
  cacheFor(hs).set(userId, deepFreeze(structuredClone(rules)));
  // https://github.com/k18k/katrix/issues/125: background failures here were discarded with .catch(() => {}), so a lost publish or
  // federation update left no trace; they are logged now, and deliberate ones carry a ts-pro-exception.
  void hs.cluster
    .publish("pushrules", { from: hs.instanceId, userId })
    .catch((err) => hs.logger.warn("Push rules cache invalidation failed; other instances may use stale rules", err));
  await hs.streams.write((stream) =>
    hs.db.upsert("account_data", { user_id: userId, room_id: "", type: M.PUSH_RULES, content: { global: rules }, stream }),
  );
  hs.notifier.notify([userId]);
}

/** Copy room-specific push rules from an upgraded room's predecessor to the new room. */
export function copyRoomPushRules(hs: Homeserver, userId: string, oldRoomId: string, newRoomId: string) {
  return withRulesLock(hs, userId, () => copyRules(hs, userId, oldRoomId, newRoomId));
}

async function copyRules(hs: Homeserver, userId: string, oldRoomId: string, newRoomId: string) {
  const rules = await storedRules(hs, userId);
  if (!rules) return;
  let changed = false;
  for (const kind of KINDS) {
    const list = rules[kind] ?? [];
    const additions: Rule[] = [];
    for (const rule of list) {
      if (rule.default) continue;
      if (kind === "room" && rule.rule_id === oldRoomId) {
        if (!list.some((r) => r.rule_id === newRoomId)) additions.push({ ...structuredClone(rule), rule_id: newRoomId });
      } else if (
        Array.isArray(rule.conditions) &&
        rule.conditions.some((c: unknown) => isObject(c) && c.key === "room_id" && c.pattern === oldRoomId)
      ) {
        const copy = structuredClone(rule);
        copy.rule_id = `${rule.rule_id}-${newRoomId}`;
        copy.conditions = rule.conditions.map((c: unknown) =>
          isObject(c) && c.key === "room_id" && c.pattern === oldRoomId ? { ...c, pattern: newRoomId } : c,
        );
        if (!list.some((r) => r.rule_id === copy.rule_id)) additions.push(copy);
      }
    }
    if (additions.length) {
      rules[kind] = [...additions, ...list];
      changed = true;
    }
  }
  if (changed) await saveRules(hs, userId, rules);
}
