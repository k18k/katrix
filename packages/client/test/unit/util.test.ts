import { test } from "node:test";
import assert from "node:assert/strict";
import { nestedRecord } from "../../src/util/records.ts";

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
