import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CALLER_SPECS, diffCallers, renderAllCallers } from "./render-workflow-callers.mjs";

test("four parameterized templates cover all eight hosted and fleet caller files", () => {
  const templates = new Set(CALLER_SPECS.map((spec) => spec.template));
  assert.deepEqual(
    [...templates].sort((a, b) => a.localeCompare(b)),
    ["claude-review", "claude-security-review", "dependabot-automerge", "managed-files-guard"],
  );
  assert.equal(CALLER_SPECS.length, 8);
});

test("committed hosted and fleet caller files match their parameterized templates", async () => {
  assert.deepEqual(await diffCallers(renderAllCallers()), []);
});

test("diffCallers reports edited and missing caller files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-callers-"));
  try {
    const outputs = renderAllCallers();
    const [first, second, ...rest] = Object.entries(outputs);
    await mkdir(path.join(root, path.dirname(first[0])), { recursive: true });
    await writeFile(path.join(root, first[0]), `${first[1]}# drift\n`);
    for (const [relative, text] of rest) {
      await mkdir(path.join(root, path.dirname(relative)), { recursive: true });
      await writeFile(path.join(root, relative), text);
    }
    const drift = await diffCallers(outputs, root);
    assert.deepEqual(drift, [
      `${first[0]}: differs from parameterized template`,
      `${second[0]}: missing`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
