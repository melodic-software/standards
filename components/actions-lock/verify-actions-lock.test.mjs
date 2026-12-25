import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LOCKFILE_VERSION, verifyActionsLock } from "./verify-actions-lock.mjs";

const SAMPLE_SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

function withTempRepo(files, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "verify-actions-lock-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function buildLockfile({ workflows, dependencies, version = LOCKFILE_VERSION }) {
  const lines = [`version: ${version}`, "workflows:"];
  for (const [wf, refs] of Object.entries(workflows)) {
    lines.push(`  ${wf}:`);
    for (const ref of refs) {
      lines.push(`    - ${ref}`);
    }
  }
  lines.push("dependencies:");
  for (const [dep, meta] of Object.entries(dependencies)) {
    lines.push(`  ${dep}:`);
    lines.push(`    commit: ${meta.commit}`);
    lines.push(`    owner_id: ${meta.owner_id}`);
    lines.push(`    repo_id: ${meta.repo_id}`);
    if (meta.uses) {
      lines.push("    uses:");
      for (const item of meta.uses) {
        lines.push(`      - ${item}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

test("verifyActionsLock passes on valid lockfile including self-repo $/ composite and parallel steps", () => {
  withTempRepo(
    {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: push",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-slim",
        "    steps:",
        "      - uses: actions/checkout@v7",
        "      - parallel:",
        "          - uses: $/.github/actions/local-helper",
      ].join("\n"),
      ".github/actions/local-helper/action.yml": [
        "name: Local Helper",
        "runs:",
        "  using: composite",
        "  steps:",
        "    - uses: actions/setup-node@v7",
      ].join("\n"),
      ".github/workflows/actions.lock": buildLockfile({
        workflows: {
          ".github/workflows/ci.yml": ["actions/checkout@v7", "actions/setup-node@v7"],
        },
        dependencies: {
          "actions/checkout@v7": {
            commit: `sha1-${SAMPLE_SHA}`,
            owner_id: 1,
            repo_id: 2,
          },
          "actions/setup-node@v7": {
            commit: `sha1-${OTHER_SHA}`,
            owner_id: 1,
            repo_id: 3,
          },
        },
      }),
    },
    (repoRoot) => {
      const result = verifyActionsLock({ repoRoot, requireAllWorkflows: true });
      assert.equal(result.status, "ok", JSON.stringify(result.findings));
      assert.equal(result.checkedWorkflows, 1);
      assert.equal(result.checkedDependencies, 2);
    },
  );
});

test("verifyActionsLock handles missing lockfile modes: skipped, required, and when-eligible", () => {
  withTempRepo(
    {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: push",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-slim",
        "    steps:",
        "      - uses: actions/checkout@v7",
      ].join("\n"),
    },
    (repoRoot) => {
      assert.equal(verifyActionsLock({ repoRoot, requireLockfile: false }).status, "skipped");

      const required = verifyActionsLock({ repoRoot, requireLockfile: true });
      assert.equal(required.status, "failed");
      assert.match(required.findings[0].message, /is missing/u);

      const eligible = verifyActionsLock({ repoRoot, requireLockfile: "when-eligible" });
      assert.equal(eligible.status, "failed");
      assert.match(eligible.findings[0].message, /1 eligible workflow/u);
    },
  );
});

test("verifyActionsLock detects missing refs, stale refs, orphan dependencies, and mismatched SHA pins", () => {
  withTempRepo(
    {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: push",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-slim",
        "    steps:",
        `      - uses: thirdparty/tool@${SAMPLE_SHA}`,
        "      - uses: actions/checkout@v7",
      ].join("\n"),
      ".github/workflows/actions.lock": buildLockfile({
        workflows: {
          ".github/workflows/ci.yml": [`thirdparty/tool@${SAMPLE_SHA}`, "actions/stale@v1"],
        },
        dependencies: {
          [`thirdparty/tool@${SAMPLE_SHA}`]: {
            commit: `sha1-${OTHER_SHA}`,
            owner_id: 10,
            repo_id: 20,
          },
          "actions/stale@v1": {
            commit: `sha1-${SAMPLE_SHA}`,
            owner_id: 1,
            repo_id: 2,
          },
          "actions/orphan@v1": {
            commit: `sha1-${SAMPLE_SHA}`,
            owner_id: 1,
            repo_id: 99,
          },
        },
      }),
    },
    (repoRoot) => {
      const result = verifyActionsLock({ repoRoot });
      assert.equal(result.status, "failed");
      const messages = result.findings.map((f) => f.message);
      assert.ok(
        messages.some(
          (m) => m.includes("missing action ref(s)") && m.includes("actions/checkout@v7"),
        ),
      );
      assert.ok(
        messages.some((m) => m.includes("stale action ref(s)") && m.includes("actions/stale@v1")),
      );
      assert.ok(messages.some((m) => m.includes("does not match its pinned SHA")));
      assert.ok(
        messages.some(
          (m) => m.includes("orphaned dependencies") && m.includes("actions/orphan@v1"),
        ),
      );
    },
  );
});

test("verifyActionsLock rejects path escapes in $/ actions and disallowed ./ actions", () => {
  withTempRepo(
    {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: push",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-slim",
        "    steps:",
        "      - uses: $/../../outside",
        "      - uses: ./.github/actions/local",
      ].join("\n"),
      ".github/workflows/actions.lock":
        "version: v0.0.3\nworkflows:\n  .github/workflows/ci.yml: []\ndependencies: {}\n",
    },
    (repoRoot) => {
      const result = verifyActionsLock({ repoRoot, allowLocalActions: false });
      assert.equal(result.status, "failed");
      const messages = result.findings.map((f) => f.message);
      assert.ok(messages.some((m) => m.includes("escapes repository root")));
      assert.ok(messages.some((m) => m.includes("must use '$/...' instead of './...'")));
    },
  );
});
