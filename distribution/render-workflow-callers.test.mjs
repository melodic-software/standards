import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CALLER_SPECS, diffCallers, renderAllCallers } from "./render-workflow-callers.mjs";

test("two parameterized templates cover all four hosted and fleet caller files", () => {
  const templates = new Set(CALLER_SPECS.map((spec) => spec.template));
  assert.deepEqual(
    [...templates].sort((a, b) => a.localeCompare(b)),
    ["dependabot-automerge", "managed-files-guard"],
  );
  assert.equal(CALLER_SPECS.length, 4);
});

test("committed hosted and fleet caller files match their parameterized templates", async () => {
  assert.deepEqual(await diffCallers(renderAllCallers()), []);
});

test("dependabot-automerge callers guard on dependabot[bot] and route hosted callers to ubuntu-slim", () => {
  const outputs = renderAllCallers();
  const hosted = outputs["components/dependabot-automerge/dependabot-automerge.yml"];
  const fleet = outputs["components/dependabot-automerge/dependabot-automerge-fleet.yml"];
  const guard = "if: github.event.pull_request.user.login == 'dependabot[bot]'";
  assert.ok(
    hosted.includes(guard),
    "hosted dependabot-automerge caller must guard on dependabot[bot]",
  );
  assert.ok(
    fleet.includes(guard),
    "fleet dependabot-automerge caller must guard on dependabot[bot]",
  );
  assert.ok(
    hosted.includes("runner: ubuntu-slim"),
    "hosted dependabot-automerge caller must use ubuntu-slim",
  );
  assert.ok(
    fleet.includes("runner: melodic-ubuntu-24.04-x64"),
    "fleet dependabot-automerge caller must keep managed fleet runner",
  );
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
