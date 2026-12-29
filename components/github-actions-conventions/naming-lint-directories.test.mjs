import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { lintRepository } from "./naming-lint.mjs";

async function repository(t) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-directories-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github"));
  return root;
}

test("a repository without workflows or actions has no findings", async (t) => {
  assert.deepEqual(await lintRepository({ root: await repository(t) }), []);
});

test("a workflow or action directory that cannot be read stops the lint", async (t) => {
  for (const directory of ["workflows", "actions"]) {
    const root = await repository(t);
    await writeFile(path.join(root, ".github", directory), "");
    await assert.rejects(lintRepository({ root }), { code: "ENOTDIR" });
  }
});
