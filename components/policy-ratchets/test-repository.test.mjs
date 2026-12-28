import assert from "node:assert/strict";
import test from "node:test";

import { git, useRepository } from "./test-repository.mjs";

test("a test repository ignores the developer's own git settings", (t) => {
  const { rootDir } = useRepository(t);
  assert.throws(() => git(rootDir, "config", "--global", "--get", "commit.gpgsign"));
});
