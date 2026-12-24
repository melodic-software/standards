import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_POLICY_PATH,
  scanRepository,
  validateConfig,
  validatePolicy,
} from "./check-context-budget.mjs";

const POLICY = validatePolicy(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));

test("committed policy.json validates", () => {
  assert.equal(POLICY.schemaVersion, 1);
  assert.equal(POLICY.budgets.length, 3);
});

test("compact AGENTS.md, CI prompts, and workflows pass", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-good-"));
  try {
    await mkdir(path.join(root, ".github", "prompts"), { recursive: true });
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(root, "AGENTS.md"), "# Repo\n\nShort index.\n");
    await writeFile(path.join(root, ".github", "prompts", "review.md"), "# Review\n\nConcise.\n");
    await writeFile(path.join(root, ".github", "workflows", "ci.yml"), "name: CI\n");
    const result = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.equal(result.filesChecked, 3);
    assert.deepEqual(result.findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("oversized AGENTS.md and CI prompt fail with progressive-disclosure fix guidance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-bad-"));
  try {
    await mkdir(path.join(root, ".github", "prompts"), { recursive: true });
    await writeFile(path.join(root, "AGENTS.md"), `${"x".repeat(9000)}\n`);
    await writeFile(
      path.join(root, ".github", "prompts", "lane.md"),
      Array.from({ length: 105 }, (_, i) => `line ${i}`).join("\n"),
    );
    const result = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.equal(result.findings.length, 2);
    assert.match(result.findings[0].message, /progressive-disclosure\.md/);
    assert.match(result.findings[1].message, /progressive-disclosure\.md/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("explicit per-file ratchets hold legacy files without widening the global ceiling", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-ratchet-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    const legacy = Array.from({ length: 520 }, (_, i) => `# line ${i}`).join("\n");
    await writeFile(path.join(root, ".github", "workflows", "legacy.yml"), `${legacy}\n`);
    const config = validateConfig({
      schemaVersion: 1,
      ratchets: {
        ".github/workflows/legacy.yml": {
          maxLines: 520,
          reason: "Legacy matrix workflow pending run-checks migration.",
        },
      },
    });
    const okResult = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.deepEqual(okResult.findings, []);

    const grown = `${legacy}\n# one extra line\n`;
    await writeFile(path.join(root, ".github", "workflows", "legacy.yml"), grown);
    const failResult = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(failResult.findings.length, 1);
    assert.equal(failResult.findings[0].limit, 520);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ratchets without a reason fail closed", () => {
  assert.throws(
    () =>
      validateConfig({
        schemaVersion: 1,
        ratchets: { ".github/workflows/legacy.yml": { maxLines: 600, reason: "" } },
      }),
    /non-empty reason/,
  );
});

test("non-numeric, negative, or fractional ceilings fail closed in config and policy", () => {
  for (const bad of [
    { maxBytes: "unlimited", reason: "bypass" },
    { maxLines: -1, reason: "negative" },
    { maxLines: 12.5, reason: "fractional" },
    { maxBytes: null, reason: "null" },
    { maxBytes: Number.POSITIVE_INFINITY, reason: "infinity" },
  ]) {
    assert.throws(
      () =>
        validateConfig({
          schemaVersion: 1,
          ratchets: { ".github/workflows/legacy.yml": bad },
        }),
      /must be a non-negative integer/,
    );
  }
  assert.throws(
    () =>
      validatePolicy({
        schemaVersion: 1,
        budgets: [{ id: "bad", globs: ["**/*.md"], maxBytes: "100" }],
      }),
    /must be a non-negative integer/,
  );
});

test("globstar patterns match nested files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-globstar-"));
  try {
    await mkdir(path.join(root, "docs", "nested", "deep"), { recursive: true });
    await writeFile(path.join(root, "docs", "nested", "deep", "guide.md"), "1234567890\n");
    const customPolicy = validatePolicy({
      schemaVersion: 1,
      budgets: [{ id: "nested-docs", globs: ["docs/**/*.md"], maxBytes: 5 }],
    });
    const result = await scanRepository({ root, policy: customPolicy, useGit: false });
    assert.equal(result.filesChecked, 1);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].file, "docs/nested/deep/guide.md");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stale ratchets referencing missing or unbudgeted files fail with context-budget-stale-ratchet", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-stale-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(root, "README.md"), "# Readme\n");
    await writeFile(path.join(root, ".github", "workflows", "active.yml"), "name: Active\n");
    const config = validateConfig({
      schemaVersion: 1,
      ratchets: {
        ".github/workflows/active.yml": {
          maxLines: 50,
          reason: "Active workflow ratchet.",
        },
        ".github/workflows/deleted.yml": {
          maxLines: 600,
          reason: "Retired workflow no longer tracked.",
        },
        "README.md": {
          maxBytes: 1000,
          reason: "File not covered by any context budget glob.",
        },
      },
    });
    const result = await scanRepository({ root, policy: POLICY, config, useGit: false });
    assert.equal(result.filesChecked, 1);
    assert.equal(result.findings.length, 2);
    assert.deepEqual(
      result.findings.map((f) => [f.file, f.rule]),
      [
        [".github/workflows/deleted.yml", "context-budget-stale-ratchet"],
        ["README.md", "context-budget-stale-ratchet"],
      ],
    );
    assert.match(result.findings[0].message, /does not exist in tracked repository files/);
    assert.match(result.findings[1].message, /does not match any context budget policy glob/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a tracked path list above 1 MiB still excludes untracked files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "context-budget-large-index-"));
  const git = (args, input) => execFileSync("git", ["-C", root, ...args], { input });
  try {
    git(["init", "--quiet"]);
    const blob = git(["hash-object", "-w", "--stdin"], "").toString().trim();
    const entries = Array.from(
      { length: 6000 },
      (_, index) => `100644 ${blob}\tassets/${"x".repeat(200)}/${index}.txt\n`,
    );
    git(["update-index", "--index-info"], entries.join(""));
    await writeFile(path.join(root, "AGENTS.md"), `${"x".repeat(9000)}\n`);
    assert.deepEqual(await scanRepository({ root, policy: POLICY }), {
      filesChecked: 0,
      findings: [],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
