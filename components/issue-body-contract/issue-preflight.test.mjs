import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { loadIssueContract, main, validateIssueBody } from "./issue-preflight.mjs";

const CLI_PATH = path.join(import.meta.dirname, "issue-preflight.mjs");

const VALID_TASK_BODY = `## Context

Nightly lockfile sync drifted on standards.

## Proposed work

- Add weekly self-relock workflow.

## Acceptance criteria

- [ ] Weekly workflow advances actions.lock cleanly.
`;

const VALID_BUG_BODY = `### Steps to reproduce

1. Run issue-preflight.mjs with H3 sections.

### Expected behavior

Accepts H2 and H3 rendered form headings.

### Actual behavior

Rejected H3 headings.

### Severity

medium

### Severity justification

Blocks automated filing of GitHub issue-form rendered bodies.
`;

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

test("issue-preflight validates valid task and bug issue bodies against contract.json", () => {
  const contract = loadIssueContract();
  assert.deepEqual(
    validateIssueBody(
      { type: "task", title: "Add weekly relock", body: VALID_TASK_BODY },
      contract,
    ),
    [],
  );
  assert.deepEqual(
    validateIssueBody({ type: "bug", title: "Fix heading parse", body: VALID_BUG_BODY }, contract),
    [],
  );
});

test("issue-preflight rejects missing sections, _No response_ placeholders, and invalid dropdown options", () => {
  const contract = loadIssueContract();
  const findings = validateIssueBody(
    {
      type: "bug",
      title: "   ",
      body: `## Steps to reproduce\n\n_No response_\n\n## Severity\n\nunknown-level\n`,
    },
    contract,
  );
  const byField = new Map(findings.map((item) => [item.field, item.rule]));
  assert.equal(byField.get("title"), "title-empty");
  assert.equal(byField.get("steps"), "section-empty");
  assert.equal(byField.get("expected"), "section-missing");
  assert.equal(byField.get("actual"), "section-missing");
  assert.equal(byField.get("severity"), "dropdown-invalid-option");
  assert.equal(byField.get("severity-justification"), "section-missing");
});

test("issue-preflight supports --body-file and exits 2 on unknown type", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "issue-preflight-"));
  try {
    const file = path.join(dir, "issue.md");
    writeFileSync(file, VALID_TASK_BODY, "utf8");
    const ok = captureIo();
    assert.equal(main(["--type", "task", "--body-file", file, "--json"], ok.io), 0);
    assert.equal(JSON.parse(ok.read().stdout).ok, true);

    const bad = captureIo();
    assert.equal(main(["--type", "nonexistent", "--body", "hi"], bad.io), 2);
    assert.match(bad.read().stderr, /Unknown issue type/u);

    const inherited = captureIo();
    assert.equal(main(["--type", "constructor", "--body", "hi"], inherited.io), 2);
    assert.match(inherited.read().stderr, /Unknown issue type/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("issue-preflight preserves code-only sections and nested subsections while stripping HTML comments", () => {
  const contract = loadIssueContract();
  const codeAndNestedBug = `## Steps to reproduce

\`\`\`bash
# Run the preflight CLI directly
node components/issue-body-contract/issue-preflight.mjs --type bug
\`\`\`

## Expected behavior

\`exit 0\`

## Actual behavior

    Error: unexpected section-empty

## Severity

medium

## Severity justification

### Impact

Blocks valid bug reports whose reproduction is a fenced code block.
`;
  assert.deepEqual(
    validateIssueBody(
      { type: "bug", title: "Code-only sections", body: codeAndNestedBug },
      contract,
    ),
    [],
  );

  const nestedTask = `## Context

### Background

Nightly lockfile sync drifted on standards.

## Proposed work

- Add weekly self-relock workflow.

## Acceptance criteria

- [ ] Weekly workflow advances actions.lock cleanly.
`;
  assert.deepEqual(
    validateIssueBody({ type: "task", title: "Nested H3 under H2", body: nestedTask }, contract),
    [],
  );

  const commentOnly = `## Context

<!-- placeholder comment only -->

## Proposed work

- Do the work.

## Acceptance criteria

- [ ] Done.
`;
  const findings = validateIssueBody(
    { type: "task", title: "Comment only section", body: commentOnly },
    contract,
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].field, "context");
  assert.equal(findings[0].rule, "section-empty");
});

test("issue-preflight CLI runs end-to-end", () => {
  const result = spawnSync(
    process.execPath,
    [CLI_PATH, "--type", "task", "--body", VALID_TASK_BODY, "--json"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);

  const start = performance.now();
  const contract = loadIssueContract();
  const findings = validateIssueBody({ type: "task", body: VALID_TASK_BODY }, contract);
  const elapsedMs = performance.now() - start;
  assert.deepEqual(findings, []);
  if (process.env.PREFLIGHT_BENCHMARK === "1") {
    assert.ok(elapsedMs < 100, `expected <100ms validation time, got ${elapsedMs.toFixed(1)}ms`);
  }
});

test("issue-preflight reports exact messages and ignores blank or absent optional fields", () => {
  const contract = {
    types: {
      note: {
        fields: [
          { id: "need", heading: "Need", required: true },
          { id: "extra", heading: "Extra", required: false },
        ],
      },
    },
  };
  const missing = {
    rule: "section-missing",
    field: "need",
    message: 'Missing required "## Need" section for issue type "note".',
  };
  const empty = {
    rule: "section-empty",
    field: "need",
    message: 'Required "## Need" section is empty for issue type "note".',
  };
  assert.deepEqual(validateIssueBody({ type: "note" }, contract), [missing]);
  assert.deepEqual(validateIssueBody({ type: "note", body: null }, contract), [missing]);
  assert.deepEqual(
    validateIssueBody({ type: "note", body: "## Need\n\n## Extra\n\n_No response_\n" }, contract),
    [empty],
  );
});
