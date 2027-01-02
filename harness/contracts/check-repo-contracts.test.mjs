import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parse as parseYaml } from "yaml";

import {
  checkAdrFormatContract,
  checkComponentStructureAndPins,
  checkDependabotLockfileCoverage,
  checkFilesReviewsRead,
  checkGuidanceIndexContract,
  checkIssueFieldsContract,
  checkMaintenanceWorkflowIssuePolicy,
  checkSelfWorkflowCallerParity,
  checkStandardsIndexContract,
  parseArguments,
  scanRepoContracts,
} from "./check-repo-contracts.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SCOPE_READ_PATTERN = /'"([\w-]+)":"false"'/g;

async function readWorkflowJobs(name) {
  const text = await readFile(path.join(REPO_ROOT, ".github/workflows", name), "utf8");
  return parseYaml(text).jobs;
}

function readFilterGroups(filters) {
  const groups = {};
  let group = [];
  for (const line of filters.split("\n").filter((entry) => entry.trim() !== "")) {
    const name = /^([\w-]+):$/.exec(line)?.[1];
    if (name) {
      group = [];
      groups[name] = group;
    } else {
      group.push(line.trim());
    }
  }
  return groups;
}

function readScopes(text) {
  return [...String(text).matchAll(SCOPE_READ_PATTERN)].map((match) => match[1]);
}

function readInputs(expressions) {
  const matches = [...expressions.join("\n").matchAll(/inputs\.([\w-]+)/g)];
  return new Set(matches.map((match) => match[1]));
}

function coversPattern(wider, pattern) {
  return (
    wider === pattern || (wider.endsWith("/**") && pattern.startsWith(wider.slice(0, -"**".length)))
  );
}

async function withTempRepo(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "repo-contracts-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("maintenance workflow issue-filing policy allows only the listed workflows and rejects other maintenance workflows", async () => {
  await withTempRepo(async (dir) => {
    const wfDir = path.join(dir, ".github/workflows");
    await mkdir(wfDir, { recursive: true });
    for (const name of [
      "audit-fleet",
      "audit-scheduled-workflows",
      "bump-pinned-versions",
      "file-recurring-issues",
      "sync-standards",
    ]) {
      await writeFile(
        path.join(wfDir, `maintenance-${name}.yml`),
        "permissions:\n  issues: write\n",
      );
    }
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

test("the issue-filing policy reads every spelling of the permission", async () => {
  const inJob = (permissions) => `jobs:\n  audit:\n    permissions: ${permissions}\n`;
  const runsText = "jobs:\n  audit:\n    steps:\n      - run: |\n          issues: write\n";
  const findingsOf = async (content) => {
    let count;
    await withTempRepo(async (dir) => {
      const wfDir = path.join(dir, ".github/workflows");
      await mkdir(wfDir, { recursive: true });
      await writeFile(path.join(wfDir, "maintenance-audit-other.yml"), content);
      count = (await checkMaintenanceWorkflowIssuePolicy(dir)).length;
    });
    return count;
  };
  for (const [content, expected] of [
    ["permissions: { contents: read, issues: write }\n", 1],
    ['permissions:\n  issues: "write"\n', 1],
    ["permissions: write-all\n", 1],
    [inJob("{ issues: 'write' }"), 1],
    [inJob("write-all"), 1],
    [inJob("{ issues: read }"), 0],
    ["permissions: read-all\n", 0],
    [runsText, 0],
  ]) {
    assert.equal(await findingsOf(content), expected, content);
  }
});

test("a maintenance workflow that is not valid YAML is named, and the other files are still judged", async () => {
  await withTempRepo(async (dir) => {
    const wfDir = path.join(dir, ".github/workflows");
    await mkdir(wfDir, { recursive: true });
    await writeFile(path.join(wfDir, "maintenance-a.yml"), "name: a\non: push\nname: b\n");
    await writeFile(path.join(wfDir, "maintenance-b.yml"), "permissions: write-all\n");
    const [broken, granted, ...others] = await checkMaintenanceWorkflowIssuePolicy(dir);
    assert.match(
      broken.message,
      /^\.github\/workflows\/maintenance-a\.yml is not valid YAML, .+ line 3, .+Fix: .+Not a fix: /,
    );
    assert.equal(granted.file, ".github/workflows/maintenance-b.yml");
    assert.deepEqual(others, []);
  });
});

test("the issue-filing message does not claim that a workflow which only reads issues files them", async () => {
  await withTempRepo(async (dir) => {
    const wfDir = path.join(dir, ".github/workflows");
    await mkdir(wfDir, { recursive: true });
    await writeFile(
      path.join(wfDir, "maintenance-list-issues.yml"),
      "permissions:\n  issues: read\njobs:\n  list:\n    steps:\n      - run: gh api '/repos/o/r/issues?state=open'\n",
    );
    const [finding] = await checkMaintenanceWorkflowIssuePolicy(dir);
    assert.match(
      finding.message,
      /^\.github\/workflows\/maintenance-list-issues\.yml has "issues: write", "write-all" or an issue API call, .+ may: maintenance-audit-fleet\.yml, .+Fix: .+Not a fix: /,
    );
  });
});

test("the files that every review reads from main must exist and hold text", async () => {
  await withTempRepo(async (dir) => {
    const criteria = path.join(dir, "REVIEW.md");
    const defaults = path.join(dir, "standards/review/policy-defaults.md");
    await mkdir(path.dirname(defaults), { recursive: true });
    await writeFile(criteria, "# Review\n");
    await writeFile(defaults, "# Defaults\n");
    assert.deepEqual(await checkFilesReviewsRead(dir), []);

    await writeFile(criteria, " \n");
    await rm(defaults);
    const findings = await checkFilesReviewsRead(dir);
    assert.deepEqual(
      findings.map(({ rule, file }) => [rule, file]),
      [
        ["review-file-missing-or-empty", "REVIEW.md"],
        ["review-file-missing-or-empty", "standards/review/policy-defaults.md"],
      ],
    );
    assert.match(findings[0].message, /ci-workflows read it .+Fix: .+is not a fix\.$/);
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
        'Titled [absolute](https://example.com/doc "Doc") and [relative](./titled.md "Titled").',
        "```md",
        "[ignored-in-fence](../ignored.md)",
        "```",
      ].join("\n"),
    );
    const findings = await checkStandardsIndexContract(dir);
    assert.deepEqual(
      findings.map((f) => f.rule).sort((a, b) => a.localeCompare(b)),
      [
        "standards-index-missing-file",
        "standards-index-relative-link",
        "standards-index-relative-link",
      ],
    );
    assert.match(findings[1].message, /relative link "\.\/titled\.md"/);
  });
});

test("standards index contract refuses a repeated surface or file and tolerates no index", async () => {
  await withTempRepo(async (dir) => {
    assert.deepEqual(await checkStandardsIndexContract(dir), []);
    await writeFixtureFiles(dir, {
      "standards/README.md": [
        "| one | testing | engineering/a.md |",
        "| one | testing | engineering/b.md |",
        "| two | testing | engineering/a.md |",
      ].join("\n"),
      "standards/engineering/a.md": "# A\n",
      "standards/engineering/b.md": "# B\n",
    });
    assert.deepEqual(
      (await checkStandardsIndexContract(dir)).map(({ message }) => message),
      [
        'Duplicate standards index surface "one".',
        'Duplicate standards index file "engineering/a.md".',
      ],
    );
  });
});

test("standards index contract requires a row for each engineering and process page", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      "standards/README.md": "| listed | testing | engineering/listed.md |\n",
      "standards/engineering/README.md": "# Engineering\n",
      "standards/engineering/listed.md": "# Listed\n",
      "standards/engineering/absent.md": "# Absent\n",
      "standards/engineering/nested/deeper.md": "# Deeper\n",
      "standards/process/unlisted.md": "# Unlisted\n",
      "standards/review/criteria.md": "# Criteria\n",
    });
    const findings = await checkStandardsIndexContract(dir);
    assert.deepEqual(
      findings.map(({ rule, file }) => [rule, file]),
      [
        ["standards-index-unindexed-file", "standards/engineering/absent.md"],
        ["standards-index-unindexed-file", "standards/process/unlisted.md"],
      ],
    );
    assert.match(findings[0].message, /Fix: add a row for "engineering\/absent\.md"/);
  });
});

test("guidance index contract enforces bidirectional completeness and unique entries", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      "guidance/README.md": [
        "# guidance",
        "",
        "| Surface | Applies when | File |",
        "|---|---|---|",
        "| design.abstraction | boundaries | design/abstraction.md |",
        "| clarity.naming | naming | clarity/naming.md |",
      ].join("\n"),
      "guidance/design/abstraction.md": "# Abstraction\n",
      "guidance/clarity/naming.md": "# Naming\n",
    });
    assert.deepEqual(await checkGuidanceIndexContract(dir), []);

    await writeFixtureFiles(dir, {
      "guidance/README.md": [
        "# guidance",
        "",
        "| Surface | Applies when | File |",
        "|---|---|---|",
        "| design.abstraction | boundaries | design/abstraction.md |",
        "| design.abstraction | duplicate surface | clarity/naming.md |",
        "| design.duplicate-file | duplicate file | design/abstraction.md |",
        "| design.missing | missing file | design/missing.md |",
      ].join("\n"),
      "guidance/design/orphan.md": "# Orphan\n",
    });
    const findings = await checkGuidanceIndexContract(dir);
    assert.deepEqual(
      findings.map(({ rule, file }) => [rule, file]).sort((a, b) => a[0].localeCompare(b[0])),
      [
        ["guidance-index-duplicate-file", "guidance/README.md"],
        ["guidance-index-duplicate-surface", "guidance/README.md"],
        ["guidance-index-missing-file", "guidance/README.md"],
        ["guidance-index-unindexed-file", "guidance/design/orphan.md"],
      ],
    );
  });
});

test("ADR format contract validates filename, unique numbering, H1, and forbidden headings", async () => {
  await withTempRepo(async (dir) => {
    const adrDir = path.join(dir, "docs/adr");
    await mkdir(adrDir, { recursive: true });
    await writeFile(
      path.join(adrDir, "0001-first-choice.md"),
      "# First choice\n\n## Considered options\n\n- Option A.\n",
    );
    await writeFile(
      path.join(adrDir, "0001-dup.md"),
      "# Duplicate number\n\n## Considered options\n\n- Option A.\n",
    );
    await writeFile(
      path.join(adrDir, "0002-bad-heading.md"),
      "# 0002 repeats number\n\n## Considered options\n\n- Option A.\n",
    );
    await writeFile(
      path.join(adrDir, "0003-no-heading.md"),
      "No heading.\n\n## Considered options\n\n- Option A.\n",
    );
    await writeFile(
      path.join(adrDir, "0005-forbidden-status.md"),
      "# Has status heading\n\n## Status\n\nAccepted.\n\n## Considered options\n\n- Option A.\n",
    );
    await writeFile(path.join(adrDir, "README.md"), "# Index\n");
    await writeFile(path.join(adrDir, "adr-template.md"), "# Template\n");

    const findings = await checkAdrFormatContract(dir);
    const rules = findings.map((f) => f.rule).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(rules, [
      "adr-duplicate-number",
      "adr-filename",
      "adr-filename",
      "adr-forbidden-status-heading",
      "adr-h1-repeats-number",
      "adr-missing-h1",
    ]);
  });
});

test("ADR format contract accepts number gaps, a record without sections, and fenced example headings", async () => {
  await withTempRepo(async (dir) => {
    const adrDir = path.join(dir, "docs/adr");
    await mkdir(adrDir, { recursive: true });
    await writeFile(
      path.join(adrDir, "0002-no-sections.md"),
      "# Use one queue\n\nTwo queues lost messages, so we use one.\n",
    );
    await writeFile(
      path.join(adrDir, "0009-with-fence.md"),
      [
        "# With fenced status example",
        "",
        "```md",
        "## Status",
        "```",
        "",
        "## Considered options",
        "",
        "- Option A.",
        "",
        "## Consequences",
        "",
        "- Trade-off.",
        "",
      ].join("\n"),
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

test("Dependabot coverage reads only tracked files when the tracked list is over 1 MiB", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      ".github/dependabot.yml": "version: 2\nupdates: []\n",
      "untracked/package-lock.json": "{}",
    });
    execFileSync("git", ["-C", dir, "init", "-q"]);
    const input = Array.from(
      { length: 6000 },
      (_, index) => `100644 ${"1".repeat(40)}\t${"a".repeat(200)}${index}\n`,
    ).join("");
    execFileSync("git", ["-C", dir, "update-index", "--index-info"], { input });
    assert.deepEqual(await checkDependabotLockfileCoverage(dir), []);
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

test("component structure check ignores gitignored leftover directories in a git repo", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      ".gitignore": "node_modules/\n",
      "components/alpha/README.md": "# alpha\n",
      "components/retired/node_modules/pkg/index.js": "export {};\n",
    });
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", ".gitignore", "components/alpha/README.md"]);

    assert.deepEqual(await checkComponentStructureAndPins(dir), []);

    await writeFixtureFiles(dir, { "components/beta/index.mjs": "export {};\n" });
    const findings = await checkComponentStructureAndPins(dir);
    assert.deepEqual(
      findings.map(({ rule, file }) => ({ rule, file })),
      [{ rule: "component-missing-readme", file: "components/beta" }],
    );
  });
});

test("component structure check handles a components listing over 1 MiB", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, { "components/alpha/README.md": "# alpha\n" });
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", "components/alpha/README.md"]);
    const input = Array.from(
      { length: 6000 },
      (_, index) => `100644 ${"1".repeat(40)}\tcomponents/alpha/${"a".repeat(200)}${index}\n`,
    ).join("");
    execFileSync("git", ["-C", dir, "update-index", "--index-info"], { input });
    assert.deepEqual(await checkComponentStructureAndPins(dir), []);
  });
});

test("pin check judges every version mention in a README", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      "components/alpha/package.json": JSON.stringify({ devDependencies: { yaml: "2.9.1" } }),
      "components/alpha/README.md": "Pins yaml@2.9.1, other@1.0.0, yaml@2.9.0 and yaml@2.8.0.\n",
    });
    const findings = await checkComponentStructureAndPins(dir);
    assert.deepEqual(
      findings.map(({ message }) => message.split(" but ", 1)[0]),
      [
        "components/alpha/README.md cites yaml@2.9.0",
        "components/alpha/README.md cites yaml@2.8.0",
      ],
    );
  });
});

test("pin check compares a scoped package by its full name", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      "components/alpha/package.json": JSON.stringify({
        devDependencies: { "@biomejs/biome": "2.6.11", yaml: "2.9.1" },
      }),
      "components/alpha/README.md": "Pins @biomejs/biome@2.0.0 and @other/yaml@1.0.0.\n",
    });
    const findings = await checkComponentStructureAndPins(dir);
    assert.deepEqual(
      findings.map(({ message }) => message.split(" but ", 1)[0]),
      ["components/alpha/README.md cites @biomejs/biome@2.0.0"],
    );
  });
});

async function writeFixtureFiles(root, files) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

test("the hook budget check runs as an agent, for which a missing tool fails instead of saving time", async () => {
  const { "check-hook-budget": job } = await readWorkflowJobs("_pr-language-checks.yml");
  const timing = job.steps.find(({ run }) => run?.includes("time-git-hooks.sh"));
  assert.ok(timing.env.AI_AGENT);
});

test("the platform tests run at the same time, and each one also when the other fails", async () => {
  const { "check-platforms": job } = await readWorkflowJobs("_pr-policy-checks.yml");
  const groups = job.steps.filter((step) => step.parallel).map((step) => step.parallel);
  const conditions = groups.map((group) =>
    group.map((step) => [
      step.name,
      step.if?.replace(/^\$\{\{ | \}\}$/g, ""),
      step["continue-on-error"],
    ]),
  );
  assert.deepEqual(conditions, [
    [
      ["Test the shared files tool", "!cancelled()", undefined],
      ["Test the handling of version skew between the checkouts", "!cancelled()", undefined],
      [
        "Test the worktree reaper against Windows processes",
        "!cancelled() && runner.os == 'Windows'",
        undefined,
      ],
    ],
  ]);
});

test("CI Status passes a skipped job only when the scopes that its gate reads are false", async () => {
  const jobs = await readWorkflowJobs("_ci.yml");
  const { "ci-status": status } = await readWorkflowJobs("pr-require-checks.yml");
  const languageJobs = await readWorkflowJobs("_pr-language-checks.yml");
  const report = status.steps.find((step) => step.id === "report");
  const options = report.with["options-json"];
  assert.ok(options.includes(`"needs-status": ${"$"}{{ needs.ci.outputs.jobs || toJSON(needs) }}`));
  assert.doesNotMatch(options, /treat-skipped-as/);

  const gatedJobs = Object.entries(jobs).flatMap(([id, job]) =>
    readScopes(job.if).map((scope) => [id, scope]),
  );
  const scopeMap = JSON.parse(/"scope-map":\s*(\{[^{}]*\})/.exec(options)[1]);
  assert.deepEqual(scopeMap, { ...Object.fromEntries(gatedJobs), "check-languages": "languages" });

  const laneInputs = jobs["check-languages"].with;
  const detectStep = jobs["detect-changes"].steps.find((step) => step.id === "detect");
  const groups = readFilterGroups(detectStep.with.filters);
  const languagePatterns = readScopes(Object.values(laneInputs)).flatMap((id) => groups[id]);
  assert.deepEqual(new Set(groups.languages), new Set(languagePatterns));

  const jobInputs = Object.values(languageJobs).map((job) => [...readInputs([job.if])]);
  assert.deepEqual(new Set(jobInputs.flat()), new Set(Object.keys(laneInputs)));
  assert.equal(jobInputs.flat().length, Object.keys(laneInputs).length);

  const { "check-toolchains": toolchains } = languageJobs;
  const laneSteps = toolchains.steps.flatMap((step) => step.parallel ?? [step]);
  assert.deepEqual(
    readInputs(laneSteps.map((step) => step.if)),
    readInputs([toolchains.if]),
    "a lane that a step reads must be able to start the job, and the other way round",
  );
});

const LOADED_PROGRAMS = {
  ".sh": /(?:standards_root|\*\})\/(components\/[\w./-]+\.(?:mjs|sh))/g,
  ".mjs": /\b(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g,
};

const CHECKS_OF_LANE = { go: ["components/preflight-providers/go-test.mjs"] };

async function listLoadedFiles(programs) {
  const files = new Set(programs);
  for (const file of files) {
    const pattern = LOADED_PROGRAMS[path.extname(file)];
    if (!pattern) continue;
    const text = await readFile(path.join(REPO_ROOT, file), "utf8");
    for (const [, target] of text.matchAll(pattern)) {
      const folder = target.startsWith(".") ? path.posix.dirname(file) : "";
      files.add(path.posix.join(folder, target));
    }
  }
  return [...files];
}

test("a lane starts when a file changes that its pre-commit or pre-push hooks load", async () => {
  const jobs = await readWorkflowJobs("_ci.yml");
  const detectStep = jobs["detect-changes"].steps.find((step) => step.id === "detect");
  const groups = Object.entries(readFilterGroups(detectStep.with.filters));
  const missing = [];
  for (const [group, patterns] of groups) {
    const hooks = patterns.filter((pattern) =>
      /^\.lefthook\/pre-commit\/[\w-]+\.sh$/.test(pattern),
    );
    const loaded = await listLoadedFiles([...hooks, ...(CHECKS_OF_LANE[group] ?? [])]);
    if (hooks.includes(".lefthook/pre-commit/standards-go.sh")) {
      assert.ok(
        loaded.includes("components/max-file-lines/git-changes.mjs"),
        "imports are followed",
      );
    }
    const uncovered = loaded.filter((file) => !patterns.some((it) => coversPattern(it, file)));
    missing.push(...uncovered.map((file) => `${group}: ${file}`));
  }
  assert.deepEqual(missing, [], "Fix: add the component of each file to that filter in _ci.yml.");
});

const NAMED_FILE_RE =
  /(?<![\w-])(?:\.github\/capabilities|components|distribution|harness)\/[\w./*-]+\.\w+/g;

function findNamedFiles(text) {
  const names = new Set(text.match(NAMED_FILE_RE) ?? []);
  return globSync([...names], { cwd: REPO_ROOT });
}

const FUNCTION_OF_SUBCOMMAND = { "install-deps": "installPolicyDeps" };

function readLaneCommands(run, program) {
  const bodies = [...run.matchAll(/run-policies\.ts ([\w-]+)/g)].map(([, subcommand]) => {
    const name = FUNCTION_OF_SUBCOMMAND[subcommand] ?? `run${subcommand.replaceAll("-", "")}Lane`;
    const body = new RegExp(`^(?:async )?function ${name}\\(.*?^\\}$`, "ims").exec(program)?.[0];
    assert.ok(body, `run-policies.ts has no function ${name} for the subcommand ${subcommand}`);
    return body;
  });
  const text = bodies.join("\n");
  const constants = [...program.matchAll(/^const (\w+) = .*$/gm)];
  const used = constants.filter(([, name]) => text.includes(name)).map(([line]) => line);
  const commands = run.replaceAll(/\S*run-policies\.ts/g, "");
  return [commands, text, ...used].join("\n");
}

async function readStepText({ run, with: { config } = {} }, program) {
  if (run) return readLaneCommands(run, program);
  return config ? readFile(path.join(REPO_ROOT, config), "utf8") : "";
}

test("a lane starts when a file changes that its commands or its tests name", async () => {
  const readText = (file) => readFile(path.join(REPO_ROOT, file), "utf8");
  const program = await readText(".github/capabilities/ci-tools/run-policies.ts");
  const ci = await readWorkflowJobs("_ci.yml");
  const { "detect-changes": detect } = ci;
  const groups = readFilterGroups(detect.steps.find((step) => step.id === "detect").with.filters);
  const languageJobs = await readWorkflowJobs("_pr-language-checks.yml");
  const jobs = { ...languageJobs, ...(await readWorkflowJobs("_pr-policy-checks.yml")) };
  const missing = new Set();
  const compared = new Set();
  for (const job of Object.values(jobs)) {
    for (const step of job.steps.flatMap((it) => it.parallel ?? [it])) {
      const inputs = [...readInputs([step.if]), ...readInputs([job.if])];
      const input = inputs.find((it) => it.startsWith("run-"));
      const patterns = groups[input?.replace("run-", "")];
      if (!patterns) continue;
      const named = findNamedFiles(await readStepText(step, program));
      const texts = await Promise.all(named.map(readText));
      const config = step.with?.config ?? [];
      for (const file of [config, named, findNamedFiles(texts.join("\n"))].flat()) {
        const covers = (it) => coversPattern(it, file) || path.posix.matchesGlob(file, it);
        if (!patterns.some(covers)) missing.add(`${input}: ${file}`);
        compared.add(input);
      }
    }
  }
  assert.deepEqual([...missing], [], "Fix: add each file to that filter in _ci.yml.");
  assert.ok(groups.biome.includes("package.json"), "the Biome action reads its version there");
  const lanes = Object.keys({ ...ci["check-languages"].with, ...ci["check-policies"].with });
  assert.deepEqual(
    compared,
    new Set(lanes.filter((it) => it.startsWith("run-"))),
    "every lane must be compared with at least one file that its run steps name",
  );
});

test("a skipped policy job or step means that no path of its filter group changed", async () => {
  const jobs = await readWorkflowJobs("_ci.yml");
  const policyJobs = await readWorkflowJobs("_pr-policy-checks.yml");
  const policyInputs = jobs["check-policies"].with;
  const jobsAndSteps = Object.values(policyJobs).flatMap((job) => [
    job,
    ...job.steps.flatMap((step) => step.parallel ?? [step]),
  ]);
  const inputs = readInputs(jobsAndSteps.map((part) => part.if));
  assert.deepEqual(inputs, new Set(Object.keys(policyInputs)));

  const detectStep = jobs["detect-changes"].steps.find((step) => step.id === "detect");
  const groups = readFilterGroups(detectStep.with.filters);
  for (const [input, expression] of Object.entries(policyInputs)) {
    const [group] = readScopes(expression);
    assert.equal(input, `run-${group}`);
    const uncovered = groups[group].filter(
      (pattern) => !groups.policies.some((wider) => coversPattern(wider, pattern)),
    );
    assert.deepEqual(uncovered, [], `the policies group must cover every ${group} path`);
  }
});

test("parseArguments fails closed on empty --root", () => {
  assert.throws(() => parseArguments(["--root", ""]), /non-empty/);
  assert.throws(() => parseArguments(["--root", "   "]), /non-empty/);
});

test("issue-fields contract flags malformed components/issue-fields/fields.json", async () => {
  await withTempRepo(async (dir) => {
    assert.deepEqual(await checkIssueFieldsContract(dir), []);
    await writeFixtureFiles(dir, {
      "components/issue-fields/fields.json": JSON.stringify({
        schemaVersion: 1,
        issueTypes: [],
        fields: [],
      }),
    });
    const findings = await checkIssueFieldsContract(dir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "issue-fields-manifest-invalid");
    assert.equal(findings[0].file, "components/issue-fields/fields.json");
  });
});

test("self workflow caller parity flags undocumented drift and stale allowlist entries", async () => {
  await withTempRepo(async (dir) => {
    await writeFixtureFiles(dir, {
      "components/work-implement/on-work-implement.yml": "name: On Work Implement\n",
      ".github/workflows/on-work-implement.yml": "name: On Work Implement\n",
      "components/pr-review/on-pull-request-review.yml": "name: On Pull Request Review\n",
      ".github/workflows/on-pull-request-review.yml":
        "name: On Pull Request Review\n# standards delta\n",
    });

    const allowed = new Map([["on-pull-request-review.yml", "Adds a standards job."]]);
    assert.deepEqual(await checkSelfWorkflowCallerParity(dir, { allowedDeltas: allowed }), []);

    await writeFile(
      path.join(dir, ".github/workflows/on-work-implement.yml"),
      "name: On Work Implement\n# drifted\n",
    );
    const driftFindings = await checkSelfWorkflowCallerParity(dir, { allowedDeltas: allowed });
    assert.equal(driftFindings.length, 1);
    assert.equal(driftFindings[0].rule, "self-caller-parity-drift");
    assert.equal(driftFindings[0].file, ".github/workflows/on-work-implement.yml");

    await writeFile(
      path.join(dir, ".github/workflows/on-work-implement.yml"),
      "name: On Work Implement\n",
    );
    await writeFile(
      path.join(dir, ".github/workflows/on-pull-request-review.yml"),
      "name: On Pull Request Review\n",
    );
    const staleFindings = await checkSelfWorkflowCallerParity(dir, {
      allowedDeltas: new Map([
        ["on-pull-request-review.yml", "No longer diverges."],
        ["on-missing.yml", "Missing file."],
      ]),
    });
    assert.deepEqual(
      staleFindings.map(({ rule, file }) => [rule, file]).sort((a, b) => a[1].localeCompare(b[1])),
      [
        ["self-caller-allowlist-stale", ".github/workflows/on-missing.yml"],
        ["self-caller-allowlist-stale", ".github/workflows/on-pull-request-review.yml"],
      ],
    );
  });
});

test("repository passes all repo-contracts checks", async () => {
  const findings = await scanRepoContracts({ root: REPO_ROOT });
  assert.deepEqual(findings, []);
});
