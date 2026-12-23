import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createTestHarness } from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

test("a required repository-local input must be supplied by every caller", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  build:
    uses: ./.github/workflows/build.yml
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      label:
        type: string
        required: true
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.ok(
    (await audit(root)).some(({ message }) => message.includes("omits required inputs: label")),
  );
});

test("repository-local reusable path traversal and unknown files fail closed", async () => {
  for (const reference of [
    "./.github/workflows/../outside.yml",
    "./.github/workflows/missing.yml",
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ${reference}
`,
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /traversal|does not exist/.test(message)));
  }
});

test("repository-local reusable calls reject extra inputs and secrets", async () => {
  for (const extra of ["with:\n      unexpected: value", "secrets:\n      unexpected: value"]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/called.yml
    ${extra}
`,
        "called.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /undeclared (?:inputs|secrets)/.test(message)));
  }
});

test("repository-local reusable recursion is rejected", async () => {
  const root = await repository({
    workflows: {
      "a.yml": `on:
  workflow_call:
jobs:
  call-b:
    uses: ./.github/workflows/b.yml
`,
      "b.yml": `on:
  workflow_call:
jobs:
  call-a:
    uses: ./.github/workflows/a.yml
`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.filter(({ message }) => /recursion cycle/.test(message)).length >= 2);
});

function supportsSymlinks() {
  const probe = mkdtempSync(path.join(tmpdir(), "symlink-probe-"));
  try {
    symlinkSync("target", path.join(probe, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

if (supportsSymlinks()) {
  test("repository-local reusable workflow symlinks are rejected", async () => {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/link.yml
`,
        "real.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
      },
    });
    await symlink("real.yml", path.join(root, ".github", "workflows", "link.yml"), "file");
    const findings = await audit(root);
    assert.ok(findings.some(({ message }) => /symlink|regular workflow file/.test(message)));
  });
}
