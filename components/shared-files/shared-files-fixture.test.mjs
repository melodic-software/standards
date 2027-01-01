import assert from "node:assert/strict";
import { test } from "node:test";

import { assertFails, BUTTON, commit, ENVIRONMENT, git, setUp } from "./shared-files-fixture.mjs";

test("a case starts no Git process to get its repositories, and changes only its own", (t) => {
  const first = setUp(t);
  const before = git(first.parts, "rev-parse", "HEAD");
  commit(first.parts, { "ui/button.js": "second" });
  first.record({ paths: ["secret"] });

  const { PATH, Path } = ENVIRONMENT;
  Object.assign(ENVIRONMENT, { PATH: "", Path: "" });
  t.after(() => Object.assign(ENVIRONMENT, { PATH, Path }));
  const second = setUp(t);
  Object.assign(ENVIRONMENT, { PATH, Path });

  assert.equal(git(second.parts, "rev-parse", "HEAD"), before);
  assert.equal(git(second.parts, "status", "--porcelain"), "");
  assert.deepEqual(JSON.parse(second.read("shared-files.json")).homes[0].paths, ["ui"]);
});

test("a case records the pauses between fetch attempts instead of waiting for them", (t) => {
  const it = setUp(t);
  it.record({ commit: "0".repeat(40) });
  assertFails(it.run(), /could not fetch/u);
  assert.equal(it.has(BUTTON), false);
  assert.deepEqual(it.pauses(), [1000, 2000]);
});
