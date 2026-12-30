import assert from "node:assert/strict";
import test from "node:test";

test("the answer is a number", () => {
  assert.equal(Number("42"), 42);
});
