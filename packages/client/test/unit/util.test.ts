import { test } from "node:test";
import assert from "node:assert/strict";
import { nestedRecord } from "../../src/util/records.ts";
import { withoutTrailing } from "../../src/util/text.ts";

// https://github.com/k18k/katrix/issues/148
test("nestedRecord keeps every key as an own property, __proto__ included", () => {
  const body = nestedRecord([
    ["@a:x", "DEV1", 1],
    ["@a:x", "DEV2", 2],
    ["__proto__", "polluted", 3],
    ["@b:x", "__proto__", 4],
  ]);
  assert.equal(JSON.stringify(body), '{"@a:x":{"DEV1":1,"DEV2":2},"__proto__":{"polluted":3},"@b:x":{"__proto__":4}}');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.getPrototypeOf(body["@b:x"]), Object.prototype);
});

// https://github.com/k18k/katrix/issues/149
test("withoutTrailing removes a character from the end only, in linear time", () => {
  assert.equal(withoutTrailing("abc==", "="), "abc");
  assert.equal(withoutTrailing("a=b", "="), "a=b");
  assert.equal(withoutTrailing("===", "="), "");
  assert.equal(withoutTrailing("", "="), "");
  // A run that is not at the end: a regex with +$ needs seconds for this.
  const started = performance.now();
  assert.equal(withoutTrailing(`${"=".repeat(200_000)}x`, "=").length, 200_001);
  assert.ok(performance.now() - started < 100);
});
