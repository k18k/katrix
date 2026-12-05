// https://github.com/k18k/katrix/issues/148 (prototype pollution, CWE-1321): request bodies keyed by user and device IDs
// were built with `(body[userId] ??= {})[deviceId] = value`. The IDs come from the server, and an ID of `__proto__`
// reached the prototype of all objects, where the next assignment added a property for the whole application.
/**
 * `{ [outer]: { [inner]: value } }` from its entries. Every key becomes an own property, whatever it is.
 */
export function nestedRecord<V>(entries: Iterable<readonly [outer: string, inner: string, value: V]>) {
  const byOuter = new Map<string, Map<string, V>>();
  for (const [outer, inner, value] of entries) {
    let inners = byOuter.get(outer);
    if (!inners) byOuter.set(outer, (inners = new Map()));
    inners.set(inner, value);
  }
  return Object.fromEntries([...byOuter].map(([outer, inners]) => [outer, Object.fromEntries(inners)]));
}
