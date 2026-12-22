import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkAdrFormatContract,
  checkComponentStructureAndPins,
  checkDependabotLockfileCoverage,
  checkMaintenanceWorkflowIssuePolicy,
  checkStandardsIndexContract,
  checkTestWiring,
  parseArguments,
  scanRepoContracts,
} from "./check-repo-contracts.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

async function withTempRepo(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "repo-contracts-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("maintenance workflow issue-filing policy allows fleet sweep and rejects other maintenance workflows", async () => {
  await withTempRepo(async (dir) => {
    const wfDir = path.join(dir, ".github/workflows");
    await mkdir(wfDir, { recursive: true });
    await writeFile(
      path.join(wfDir, "maintenance-audit-fleet.yml"),
      "permissions:\n  issues: write\n",
    );
    await writeFile(
      path.join(wfDir, "maintenance-sync-standards.yml"),
      "permissions:\n  contents: read\n",
    );
    assert.deepEqual(await checkMaintenanceWorkflowIssuePolicy(dir), []);

    await writeFile(
      path.join(wfDir, "maintenance-audit-other.yml"),
      "permissions:\n  issues: write\n",
    );
    const findings = await checkMaintenanceWorkflowIssuePolicy(dir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "maintenance-no-issue-filing");
    assert.equal(findings[0].file, ".github/workflows/maintenance-audit-other.yml");
  });
});

test("standards index contract requires existing files and absolute links only", async () => {
  await withTempRepo(async (dir) => {
    await mkdir(path.join(dir, "standards/engineering"), { recursive: true });
    await writeFile(
      path.join(dir, "standards/README.md"),
      [
        "## Standards index",
        "",
        "| Surface | Applies when | File |",
        "|---|---|---|",
        "| sample | testing | engineering/sample.md |",
        "| missing | missing | engineering/missing.md |",
      ].join("\n"),
    );
    await writeFile(
      path.join(dir, "standards/engineering/sample.md"),
      [
        "# Sample",
        "",
        "Valid [absolute](https://example.com/doc) and [anchor](#section).",
        "Broken [relative](../process/other.md).",
        "```md",
        "[ignored-in-fence](../ignored.md)",
        "```",
      ].join("\n"),
    );
    const findings = await checkStandardsIndexContract(dir);
    assert.deepEqual(
      findings.map((f) => f.rule).sort((a, b) => a.localeCompare(b)),
      ["standards-index-missing-file", "standards-index-relative-link"],
    );
  });
});

test("ADR format contract validates filename, unique numbering, and H1", async () => {
  await withTempRepo(async (dir) => {
    const adrDir = path.join(dir, "docs/adr");
    await mkdir(adrDir, { recursive: true });
    await writeFile(path.join(adrDir, "0001-first-choice.md"), "# First choice\n");
    await writeFile(path.join(adrDir, "0001-dup.md"), "# Duplicate number\n");
    await writeFile(path.join(adrDir, "0002-bad-heading.md"), "# 0002 repeats number\n");
    await writeFile(path.join(adrDir, "0003-no-heading.md"), "No heading.\n");
    await writeFile(path.join(adrDir, "README.md"), "# Index\n");
    await writeFile(path.join(adrDir, "adr-template.md"), "# Template\n");

    const findings = await checkAdrFormatContract(dir);
    const rules = findings.map((f) => f.rule).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(rules, [
      "adr-duplicate-number",
      "adr-filename",
      "adr-filename",
      "adr-h1-repeats-number",
      "adr-missing-h1",
    ]);
  });
});

test("ADR format contract accepts number gaps and any or no status line", async () => {
  await withTempRepo(async (dir) => {
    const adrDir = path.join(dir, "docs/adr");
    await mkdir(adrDir, { recursive: true });
    await writeFile(path.join(adrDir, "0002-no-status.md"), "# No status\n");
    await writeFile(path.join(adrDir, "0005-accepted.md"), "# Accepted\n\n- Status: accepted\n");
    await writeFile(
      path.join(adrDir, "0009-replaced.md"),
      "# Replaced\n\n- Status: superseded by [ADR-0001](0001-deleted.md)\n",
    );

    assert.deepEqual(await checkAdrFormatContract(dir), []);
  });
});

test("Dependabot coverage flags package-lock.json roots missing from .github/dependabot.yml", async () => {
  await withTempRepo(async (dir) => {
    await mkdir(path.join(dir, ".github"), { recursive: true });
    await mkdir(path.join(dir, "components/alpha"), { recursive: true });
    await mkdir(path.join(dir, "components/beta"), { recursive: true });
    await mkdir(path.join(dir, "components/gamma"), { recursive: true });
    await writeFile(
      path.join(dir, ".github/dependabot.yml"),
      [
        "version: 2",
        "updates:",
        "  - directory: /",
        "    package-ecosystem: npm",
        "  - package-ecosystem: npm",
        '    directories: ["/components/beta", "/components/gamma"]',
      ].join("\n"),
    );
    await writeFile(path.join(dir, "package-lock.json"), "{}");
    await writeFile(path.join(dir, "components/alpha/package-lock.json"), "{}");
    await writeFile(path.join(dir, "components/beta/package-lock.json"), "{}");
    await writeFile(path.join(dir, "components/gamma/package-lock.json"), "{}");

    const findings = await checkDependabotLockfileCoverage(dir, { useGit: false });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "dependabot-missing-npm-root");
    assert.match(findings[0].message, /\/components\/alpha/);
  });
});

test("component structure and pin check catches missing README and stale package.json pin", async () => {
  await withTempRepo(async (dir) => {
    await mkdir(path.join(dir, "components/alpha"), { recursive: true });
    await mkdir(path.join(dir, "components/beta"), { recursive: true });
    await writeFile(
      path.join(dir, "components/alpha/package.json"),
      JSON.stringify({ dependencies: { yaml: "2.9.1" } }),
    );
    await writeFile(path.join(dir, "components/alpha/README.md"), "Pins yaml@2.9.0.\n");

    const findings = await checkComponentStructureAndPins(dir);
    assert.deepEqual(
      findings.map((f) => f.rule).sort((a, b) => a.localeCompare(b)),
      ["component-missing-readme", "component-readme-stale-pin"],
    );
  });
});

async function writeFixtureFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

test("test wiring flags a test file that no workflow command reaches", async () => {
  await withTempRepo(async (dir) => {
    const lanes = ".github/capabilities/ci-tools/lanes.ts";
    await writeFixtureFiles(dir, {
      ".github/workflows/checks.yml": [
        "on:",
        "  pull_request:",
        '    paths: ["components/filter-only/filter-only.test.sh"]',
        "jobs:",
        "  check:",
        "    steps:",
        "      - run: bash components/direct/direct.test.sh",
        "      - parallel:",
        `          - run: node ${lanes} all`,
      ].join("\n"),
      [lanes]: [
        'run("npm", ["run", "test:reached"]);',
        'run("bash", ["./components/lane/lane.test.sh"]);',
        'run("python3", ["-m", "unittest", "discover", "-s", "components/py", "-p", "test_*.py"]);',
      ].join("\n"),
      "package.json": JSON.stringify({
        scripts: {
          "test:reached": "npm run test:nested",
          "test:nested": 'node --test "components/glob/*.test.mjs"',
          "test:orphan-script": "node --test components/orphan/orphan-script.test.mjs",
        },
      }),
      "components/direct/direct.test.sh": "",
      "components/lane/lane.test.sh": "",
      "components/py/test_one.py": "",
      "components/glob/one.test.mjs": "",
      "components/glob/fixtures/bad/sample.test.mjs": "",
      "components/filter-only/filter-only.test.sh": "",
      "components/glob/nested/two.test.mjs": "",
      "components/orphan/orphan-script.test.mjs": "",
      "components/orphan/orphan.test.sh": "",
      "components/orphan/README.md": "Run `components/orphan/orphan.test.sh`.\n",
      "components/orphan/test_orphan.py": "",
    });

    const findings = await checkTestWiring(dir, { useGit: false });
    assert.deepEqual([...new Set(findings.map((f) => f.rule))], ["test-file-not-run"]);
    assert.deepEqual(
      findings.map((f) => f.file).sort((a, b) => a.localeCompare(b)),
      [
        "components/filter-only/filter-only.test.sh",
        "components/glob/nested/two.test.mjs",
        "components/orphan/orphan-script.test.mjs",
        "components/orphan/orphan.test.sh",
        "components/orphan/test_orphan.py",
      ],
    );
  });
});

test("parseArguments fails closed on empty --root", () => {
  assert.throws(() => parseArguments(["--root", ""]), /non-empty/);
  assert.throws(() => parseArguments(["--root", "   "]), /non-empty/);
});

test("repository passes all repo-contracts checks", async () => {
  const findings = await scanRepoContracts({ root: REPO_ROOT });
  assert.deepEqual(findings, []);
});
