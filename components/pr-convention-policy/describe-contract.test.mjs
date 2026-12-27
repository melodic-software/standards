import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  extractTemplateSections,
  formatPrContractText,
  main,
  resolveRepoPrContract,
} from "./describe-contract.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function captureIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write: (chunk) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

test("extractTemplateSections ignores comments, fences, and duplicates", () => {
  const markdown = [
    "<!-- ## Ignored Comment -->",
    "```md",
    "## Ignored Fence",
    "```",
    "## Summary ##",
    "### Subsection ignored",
    "## Verification",
    "## summary",
  ].join("\n");
  assert.deepEqual(extractTemplateSections(markdown), ["Summary", "Verification"]);
});

test("resolveRepoPrContract defaults to standards policy.json when repo has no overrides", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "describe-contract-default-"));
  try {
    const start = performance.now();
    const resolved = resolveRepoPrContract({ repoRoot: dir });
    const elapsedMs = performance.now() - start;

    assert.equal(resolved.contract.title.source, "standards:policy.json");
    assert.equal(resolved.contract.body.templateSource, "standards:policy.json");
    assert.deepEqual(resolved.contract.body.requiredSections, ["Summary", "Fix", "Verification"]);
    assert.deepEqual(resolved.contract.body.sectionAliases, { Fix: ["Changes"] });
    assert.equal(resolved.contract.title.requireScope, false);
    assert.equal(resolved.contract.body.linkageMode, "advisory");
    assert.equal(resolved.contract.lifecycle.draft, "allow");
    if (process.env.PREFLIGHT_BENCHMARK === "1") {
      assert.ok(elapsedMs < 50, `expected <50ms, got ${elapsedMs.toFixed(1)}ms`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRepoPrContract layers automation.json, source-control.yaml, and PR templates", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "describe-contract-layers-"));
  try {
    mkdirSync(path.join(dir, "docs", "conventions"), { recursive: true });
    mkdirSync(path.join(dir, ".github"), { recursive: true });
    writeFileSync(
      path.join(dir, "docs", "conventions", "source-control.yaml"),
      "pr_title_pattern: '^(feat|fix|docs)(\\(.+\\))?!?: .+$'\n",
      "utf8",
    );
    writeFileSync(
      path.join(dir, ".github", "PULL_REQUEST_TEMPLATE.md"),
      "## Context\n\n## Changes\n\n## Evidence\n",
      "utf8",
    );

    const fromYaml = resolveRepoPrContract({ repoRoot: dir });
    assert.deepEqual(fromYaml.contract.title.allowedTypes, ["feat", "fix", "docs"]);
    assert.equal(fromYaml.contract.title.source, "docs/conventions/source-control.yaml");
    assert.deepEqual(fromYaml.contract.body.requiredSections, ["Context", "Changes", "Evidence"]);
    assert.equal(fromYaml.contract.body.templateSource, ".github/PULL_REQUEST_TEMPLATE.md");

    writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({
        checks: {
          prContract: {
            types: ["feat", "ci"],
            requireScope: true,
            linkageMode: "enforce",
            draft: "refuse",
            holdLabel: "hold-release",
            issueRefPattern: "ENG-[0-9]+",
          },
        },
      }),
      "utf8",
    );

    const fromAutomation = resolveRepoPrContract({ repoRoot: dir });
    assert.deepEqual(fromAutomation.contract.title.allowedTypes, ["feat", "ci"]);
    assert.equal(fromAutomation.contract.title.requireScope, true);
    assert.equal(fromAutomation.contract.title.source, "automation.json:checks.prContract.types");
    assert.equal(fromAutomation.contract.body.linkageMode, "enforce");
    assert.equal(fromAutomation.contract.body.issueRefPattern, "ENG-[0-9]+");
    assert.equal(fromAutomation.contract.lifecycle.draft, "refuse");
    assert.equal(fromAutomation.contract.lifecycle.holdLabel, "hold-release");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("describe-contract CLI outputs text and JSON cleanly on standards itself", async () => {
  const jsonRun = captureIo();
  const jsonCode = await main(["--repo-root", REPO_ROOT, "--json"], jsonRun.io);
  assert.equal(jsonCode, 0, jsonRun.read().stderr);
  const parsed = JSON.parse(jsonRun.read().stdout);
  assert.equal(parsed.repoRoot, REPO_ROOT);
  assert.ok(Array.isArray(parsed.contract.body.requiredSections));

  const textRun = captureIo();
  const textCode = await main(["--repo-root", REPO_ROOT], textRun.io);
  assert.equal(textCode, 0, textRun.read().stderr);
  assert.match(textRun.read().stdout, /Title \(enforce/u);
  assert.match(textRun.read().stdout, /required sections:/u);
  assert.equal(
    textRun.read().stdout,
    formatPrContractText(resolveRepoPrContract({ repoRoot: REPO_ROOT })),
  );
});
