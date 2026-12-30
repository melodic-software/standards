import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  auditRepository,
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
} from "./concurrency-policy.mjs";

const CANONICAL_GROUP = `concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
`;
const CANONICAL = `${CANONICAL_GROUP}  cancel-in-progress: true\n`;
const REF_BLOCK = `concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true
`;
const PUSH_AND_PULL_REQUEST = "on:\n  push:\n    branches: [main]\n  pull_request:";
const JOBS = 'jobs:\n  build:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: "true"\n';
const temporaryRoots = [];

const COMPACT_PREDICATE = `github.event.pull_request.head.repo.full_name == github.repository && contains(',labeled:false,unlabeled:false,edited:false,', format(',{0}:{1},', github.event.action, github.event.changes.base != null))`;
const BOOLEAN_PREDICATE = `github.event.pull_request.head.repo.full_name == github.repository && (github.event.action == 'labeled' || github.event.action == 'unlabeled' || (github.event.action == 'edited' && !github.event.changes.base))`;
const FROMJSON_PREDICATE = `github.event.pull_request.head.repo.full_name == github.repository && (contains(fromJSON('["labeled","unlabeled"]'), github.event.action) || (github.event.action == 'edited' && !github.event.changes.base))`;
const CONTRACT_BRANCH = `format('ci-contract-{0}-{1}', github.event.pull_request.number, github.run_id)`;
const SPACED_PREDICATE = COMPACT_PREDICATE.replace(
  "',labeled:false,unlabeled:false,edited:false,'",
  "', labeled:false,unlabeled:false,edited:false,'",
);
const CLAUSE_DROPPED_PREDICATE = BOOLEAN_PREDICATE.replace(
  "(github.event.action == 'edited' && !github.event.changes.base)",
  "github.event.action == 'edited'",
);

function branchedSingleLine(
  fallback,
  contractBranch = CONTRACT_BRANCH,
  predicate = COMPACT_PREDICATE,
) {
  return `concurrency:
  group: \${{ (${predicate}) && ${contractBranch} || format('{0}-{1}', github.workflow, github.event.pull_request.number || ${fallback}) }}
  cancel-in-progress: true
`;
}

function branchedFolded(fallback, cancelInProgress = "true", predicate = COMPACT_PREDICATE) {
  return `concurrency:
  group: >-
    \${{ (${predicate})
        && ${CONTRACT_BRANCH}
        || format('{0}-{1}', github.workflow, github.event.pull_request.number || ${fallback}) }}
  cancel-in-progress: ${cancelInProgress}
`;
}

function workflow(onYaml, concurrencyYaml = "") {
  return `${onYaml}\n${concurrencyYaml}${JOBS}`;
}

async function repository({ config, workflows = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "concurrency-policy-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  if (config !== undefined) {
    await writeFile(
      path.join(root, ".github", "concurrency-policy.json"),
      typeof config === "string" ? config : `${JSON.stringify(config, null, 2)}\n`,
    );
  }
  for (const [name, source] of Object.entries(workflows)) {
    await writeFile(path.join(root, ".github", "workflows", name), source);
  }
  return root;
}

async function auditWorkflow(file, source, config) {
  return auditRepository({ root: await repository({ config, workflows: { [file]: source } }) });
}

const auditCi = (concurrencyYaml, onYaml = "on: pull_request") =>
  auditWorkflow("ci.yml", workflow(onYaml, concurrencyYaml));

const delegatedException = (file, justification) => ({
  schemaVersion: 1,
  exceptions: {
    [`.github/workflows/${file}`]: { reason: "delegated-job-level", justification },
  },
});

function rules(findings) {
  return findings
    .filter((item) => item.level !== "info")
    .map((item) => `${item.file}:${item.rule}`)
    .sort();
}

function fallbacks(findings) {
  return findings
    .filter((item) => item.level === "info")
    .map((item) => `${item.file}:${item.rule}:${item.fallback}`)
    .sort();
}

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

test("command-line parsing preserves defaults and follows strict Node syntax", () => {
  assert.deepEqual(parseArguments(["--"]), {
    root: process.cwd(),
    configPath: ".github/concurrency-policy.json",
    json: false,
  });
  assert.deepEqual(parseArguments(["--json", "--root=repo", "--config=config.json"]), {
    root: "repo",
    configPath: "config.json",
    json: true,
  });
  assert.equal(parseArguments(["--root=-repo"]).root, "-repo");

  for (const [argv, pattern] of [
    [["--unknown"], /Unknown option/u],
    [["--root", "-repo"], /ambiguous/u],
    [["repo"], /Unexpected argument/u],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error) => error instanceof ConfigurationError && pattern.test(error.message),
    );
  }
});

test("canonical block on a pull_request workflow passes", async () => {
  const findings = await auditCi(CANONICAL);
  assert.deepEqual(rules(findings), []);
  assert.deepEqual(fallbacks(findings), [
    ".github/workflows/ci.yml:concurrency-group-fallback:github.run_id",
  ]);
});

test("quoted group string and extra expression whitespace still conform", async () => {
  const quoted = `concurrency:
  group: "\${{  github.workflow  }}-\${{ github.event.pull_request.number||github.run_id }}"
  cancel-in-progress: true
`;
  assert.deepEqual(rules(await auditCi(quoted, "on:\n  pull_request:")), []);
});

test("pull_request_target with the canonical block passes", async () => {
  assert.deepEqual(rules(await auditCi(CANONICAL, "on: pull_request_target")), []);
});

test("array and mapping on: forms are recognized as pull-request-triggered", async () => {
  assert.deepEqual(rules(await auditCi(CANONICAL, "on: [push, pull_request]")), []);
  assert.deepEqual(rules(await auditCi(CANONICAL, PUSH_AND_PULL_REQUEST)), []);
});

test("non-pull-request workflows are out of scope", async () => {
  const root = await repository({
    workflows: {
      "release.yml": workflow("on:\n  push:\n    tags: ['v*']"),
      "schedule.yml": workflow("on:\n  schedule:\n    - cron: '0 0 * * 0'"),
      "reusable.yml": workflow("on: workflow_call"),
      "dispatch.yml": workflow("on: workflow_dispatch"),
    },
  });
  assert.deepEqual(await auditRepository({ root }), []);
});

test("repository with no workflows directory passes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "concurrency-policy-empty-"));
  temporaryRoots.push(root);
  assert.deepEqual(await auditRepository({ root }), []);
});

test("the ci-perf branched group passes single-line and folded, with either fallback", async () => {
  for (const fallback of ["github.ref", "github.run_id"]) {
    const singleFindings = await auditCi(branchedSingleLine(fallback));
    assert.deepEqual(rules(singleFindings), []);
    assert.deepEqual(fallbacks(singleFindings), [
      `.github/workflows/ci.yml:concurrency-group-fallback:${fallback}`,
    ]);

    const foldedFindings = await auditCi(branchedFolded(fallback), PUSH_AND_PULL_REQUEST);
    assert.deepEqual(rules(foldedFindings), []);
    assert.deepEqual(fallbacks(foldedFindings), [
      `.github/workflows/ci.yml:concurrency-group-fallback:${fallback}`,
    ]);
  }
});

test("the branched group pairs with either accepted cancel-in-progress value", async () => {
  const compactContractOnlyCancel = `\${{ !(${COMPACT_PREDICATE}) }}`;
  const booleanContractOnlyCancel = `\${{ !(${BOOLEAN_PREDICATE}) }}`;
  for (const cancel of ["true", compactContractOnlyCancel, booleanContractOnlyCancel]) {
    assert.deepEqual(rules(await auditCi(branchedFolded("github.run_id", cancel))), []);
  }
});

test("both compact and boolean branched groups pass with either fallback", async () => {
  for (const predicate of [COMPACT_PREDICATE, BOOLEAN_PREDICATE]) {
    for (const fallback of ["github.ref", "github.run_id"]) {
      const findings = await auditCi(branchedSingleLine(fallback, CONTRACT_BRANCH, predicate));
      assert.deepEqual(rules(findings), []);
      assert.deepEqual(fallbacks(findings), [
        `.github/workflows/ci.yml:concurrency-group-fallback:${fallback}`,
      ]);
    }
  }
});

test("fromJSON predicate is rejected in both branched group and cancel-in-progress", async () => {
  for (const fallback of ["github.ref", "github.run_id"]) {
    assert.deepEqual(
      rules(await auditCi(branchedSingleLine(fallback, CONTRACT_BRANCH, FROMJSON_PREDICATE))),
      [".github/workflows/ci.yml:concurrency-group-drift"],
    );
  }
  assert.deepEqual(
    rules(
      await auditCi(`${CANONICAL_GROUP}  cancel-in-progress: \${{ !(${FROMJSON_PREDICATE}) }}\n`),
    ),
    [".github/workflows/ci.yml:concurrency-cancel-missing"],
  );
});

test("a branched group whose predicate drifts by one byte is rejected", async () => {
  const bare = `\${{ ${COMPACT_PREDICATE} && ${CONTRACT_BRANCH} || format('{0}-{1}', github.workflow, github.event.pull_request.number || github.run_id) }}`;
  for (const predicate of [SPACED_PREDICATE, CLAUSE_DROPPED_PREDICATE]) {
    assert.notEqual(predicate, COMPACT_PREDICATE);
    assert.notEqual(predicate, BOOLEAN_PREDICATE);
    assert.deepEqual(
      rules(await auditCi(branchedSingleLine("github.run_id", CONTRACT_BRANCH, predicate))),
      [".github/workflows/ci.yml:concurrency-group-drift"],
    );
  }

  assert.deepEqual(
    rules(await auditCi(`concurrency:\n  group: ${bare}\n  cancel-in-progress: true\n`)),
    [".github/workflows/ci.yml:concurrency-group-drift"],
  );
});

test("a fallback term other than github.ref or github.run_id is rejected", async () => {
  for (const fallback of [
    "github.head_ref",
    "github.sha",
    "github.ref_name",
    "github.run_number",
  ]) {
    const findings = await auditCi(branchedSingleLine(fallback));
    assert.deepEqual(rules(findings), [".github/workflows/ci.yml:concurrency-group-drift"]);
    assert.deepEqual(fallbacks(findings), []);
  }
});

test("a contract branch without github.run_id is rejected", async () => {
  const branches = [
    `format('ci-contract-{0}', github.event.pull_request.number)`,
    `format('ci-contract-{0}-{1}', github.event.pull_request.number, github.sha)`,
    `format('ci-contract-{0}-{1}', github.event.pull_request.number, github.run_attempt)`,
  ];
  for (const contractBranch of branches) {
    assert.deepEqual(rules(await auditCi(branchedSingleLine("github.run_id", contractBranch))), [
      ".github/workflows/ci.yml:concurrency-group-drift",
    ]);
  }
});

test("missing top-level concurrency on a pull_request workflow is flagged", async () => {
  assert.deepEqual(rules(await auditCi()), [".github/workflows/ci.yml:concurrency-missing"]);
});

const REVIEW_GROUP = `\${{ github.workflow }}-\${{ needs.resolve-review-trigger.outputs.pr-number || github.event.pull_request.number || github.run_id }}`;
const REVIEW_CONCURRENCY = `    concurrency:
      group: ${REVIEW_GROUP}
      cancel-in-progress: true
`;
const VERIFY_TRIGGER_JOB = `  verify-trigger:
    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main
`;

function reviewWorkflow(
  concurrencyYaml,
  { job = "review-pull-request", needs = "[resolve-review-trigger]", legacy = false } = {},
) {
  return `on:
  pull_request:
    types: [unlabeled, ready_for_review]
  workflow_dispatch:
jobs:
  resolve-review-trigger:${legacy ? "\n    needs: [verify-trigger]" : ""}
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-resolve-trigger.yml@main
  ${job}:
    needs: ${needs}
${concurrencyYaml}    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
${legacy ? VERIFY_TRIGGER_JOB : ""}`;
}

const auditReview = (source, file = "on-pull-request-review.yml") => auditWorkflow(file, source);

test("the review workflow passes with the shared concurrency on its review job", async () => {
  assert.deepEqual(rules(await auditReview(reviewWorkflow(REVIEW_CONCURRENCY))), []);
});

test("legacy review callers can depend on verify-trigger directly or through the resolver", async () => {
  for (const needs of ["[verify-trigger, resolve-review-trigger]", "resolve-review-trigger"]) {
    const legacy = reviewWorkflow(REVIEW_CONCURRENCY, { needs, legacy: true });
    assert.deepEqual(rules(await auditReview(legacy)), [], needs);
  }
});

test("a dangling verify-trigger outside the review job's needs chain fails closed", async () => {
  const findings = await auditReview(reviewWorkflow(REVIEW_CONCURRENCY) + VERIFY_TRIGGER_JOB);
  assert.deepEqual(rules(findings), [
    ".github/workflows/on-pull-request-review.yml:concurrency-missing",
  ]);
  assert.match(findings[0].message, /^job `verify-trigger` runs apart from `review-pull-request`/u);
});

const statedFix = (message) => message.match(/`(concurrency: \{.+?\})`/u)[1];

test("the review workflow without concurrency on the job is flagged, and the stated fix clears it", async () => {
  const findings = await auditReview(reviewWorkflow(""));
  assert.deepEqual(rules(findings), [
    ".github/workflows/on-pull-request-review.yml:concurrency-missing",
  ]);
  assert.match(findings[0].message, /Not a fix: an exception/u);
  const fixed = `    ${statedFix(findings[0].message)}\n`;
  assert.deepEqual(rules(await auditReview(reviewWorkflow(fixed))), []);
});

test("the fix stated for a missing top-level block clears the finding", async () => {
  const [found] = await auditCi();
  assert.equal(found.rule, "concurrency-missing");
  assert.deepEqual(rules(await auditCi(`${statedFix(found.message)}\n`)), []);
});

test("a job outside the review job's needs chain is flagged, and the stated fix clears it", async () => {
  const review = reviewWorkflow(REVIEW_CONCURRENCY);
  const extraJob = (needs) =>
    `${review}  extra:\n${needs}    runs-on: ubuntu-24.04\n    steps:\n      - run: "true"\n`;
  for (const needs of ["", "    needs: resolve-review-trigger\n", "    needs: extra\n"]) {
    const findings = await auditReview(extraJob(needs));
    assert.deepEqual(
      rules(findings),
      [".github/workflows/on-pull-request-review.yml:concurrency-missing"],
      needs,
    );
    assert.match(findings[0].message, /^job `extra` /u);
    assert.match(findings[0].message, /move it to its own workflow/u);
  }
  assert.deepEqual(rules(await auditReview(extraJob("    needs: [review-pull-request]\n"))), []);
  const transitive = `${extraJob("    needs: review-pull-request\n")}  last:\n    needs: [extra]\n    runs-on: ubuntu-24.04\n    steps:\n      - run: "true"\n`;
  assert.deepEqual(rules(await auditReview(transitive)), []);
});

test("any other job-level concurrency on the review workflow is flagged", async () => {
  const drifted = [
    reviewWorkflow(REVIEW_CONCURRENCY.replace("true", "false")),
    reviewWorkflow(REVIEW_CONCURRENCY.replace("true", `\${{ !(${COMPACT_PREDICATE}) }}`)),
    reviewWorkflow(REVIEW_CONCURRENCY.replace("      cancel-in-progress: true\n", "")),
    reviewWorkflow(REVIEW_CONCURRENCY.replace(REVIEW_GROUP, `\${{ github.head_ref }}`)),
    reviewWorkflow(`${REVIEW_CONCURRENCY}      queue: max\n`),
    reviewWorkflow(`    concurrency: ${REVIEW_GROUP}\n`),
    reviewWorkflow(REVIEW_CONCURRENCY, { job: "review" }),
    reviewWorkflow(REVIEW_CONCURRENCY, { needs: "[verify-trigger]", legacy: true }),
    "on: pull_request\njobs:\n  review-pull-request: null\n",
    "on: pull_request\n",
  ];
  for (const source of drifted) {
    assert.deepEqual(
      rules(await auditReview(source)),
      [".github/workflows/on-pull-request-review.yml:concurrency-missing"],
      source,
    );
  }
});

test("job-level concurrency does not replace the top-level block in another workflow", async () => {
  const findings = await auditReview(reviewWorkflow(REVIEW_CONCURRENCY), "ci.yml");
  assert.deepEqual(rules(findings), [".github/workflows/ci.yml:concurrency-missing"]);
});

test("github.ref group drifts from the canonical pull-request-number form", async () => {
  assert.deepEqual(rules(await auditCi(REF_BLOCK, PUSH_AND_PULL_REQUEST)), [
    ".github/workflows/ci.yml:concurrency-group-drift",
  ]);
});

test("head_ref variant is treated as drift from the standard", async () => {
  const headRefBlock = `concurrency:
  group: \${{ github.workflow }}-\${{ github.head_ref || github.run_id }}
  cancel-in-progress: true
`;
  assert.deepEqual(rules(await auditCi(headRefBlock)), [
    ".github/workflows/ci.yml:concurrency-group-drift",
  ]);
});

test("canonical group without cancel-in-progress is flagged", async () => {
  assert.deepEqual(rules(await auditCi(CANONICAL_GROUP)), [
    ".github/workflows/ci.yml:concurrency-cancel-missing",
  ]);
});

test("cancel-in-progress as false or an expression is flagged, not crashed", async () => {
  for (const cancel of ["false", `\${{ github.event_name == 'pull_request' }}`]) {
    assert.deepEqual(rules(await auditCi(`${CANONICAL_GROUP}  cancel-in-progress: ${cancel}\n`)), [
      ".github/workflows/ci.yml:concurrency-cancel-missing",
    ]);
  }
});

test("required-check workflows accept explicit cancel-in-progress: false with canonical group", async () => {
  for (const name of [
    "pr-check-contract.yml",
    "pr-require-checks.yml",
    "pr-verify-branch-origin.yml",
  ]) {
    const findings = await auditWorkflow(
      name,
      workflow("on: pull_request", `${CANONICAL_GROUP}  cancel-in-progress: false\n`),
    );
    assert.deepEqual(rules(findings), []);
    assert.deepEqual(fallbacks(findings), [
      `.github/workflows/${name}:concurrency-group-fallback:github.run_id`,
    ]);
  }
});

test("required-check workflows still reject omitted cancel-in-progress, shorthand, expressions, and drifted groups", async () => {
  const cases = [
    [
      "pr-check-contract.yml",
      CANONICAL_GROUP,
      [".github/workflows/pr-check-contract.yml:concurrency-cancel-missing"],
    ],
    [
      "pr-check-contract.yml",
      `concurrency: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}\n`,
      [".github/workflows/pr-check-contract.yml:concurrency-cancel-missing"],
    ],
    [
      "pr-require-checks.yml",
      `${CANONICAL_GROUP}  cancel-in-progress: \${{ github.event_name == 'pull_request' }}\n`,
      [".github/workflows/pr-require-checks.yml:concurrency-cancel-missing"],
    ],
    [
      "pr-verify-branch-origin.yml",
      CANONICAL_GROUP,
      [".github/workflows/pr-verify-branch-origin.yml:concurrency-cancel-missing"],
    ],
    [
      "pr-check-contract.yml",
      `concurrency:\n  group: \${{ github.workflow }}-\${{ github.head_ref }}\n  cancel-in-progress: false\n`,
      [".github/workflows/pr-check-contract.yml:concurrency-group-drift"],
    ],
  ];
  for (const [name, concurrencyYaml, expected] of cases) {
    const findings = await auditWorkflow(name, workflow("on: pull_request", concurrencyYaml));
    assert.deepEqual(rules(findings), expected);
  }
});

test("the ci-perf contract-only cancel expression passes, and only byte-identically", async () => {
  const withCancel = (predicate) =>
    auditCi(`${CANONICAL_GROUP}  cancel-in-progress: \${{ !(${predicate}) }}\n`);
  assert.deepEqual(rules(await withCancel(COMPACT_PREDICATE)), []);
  assert.deepEqual(rules(await withCancel(BOOLEAN_PREDICATE)), []);

  assert.deepEqual(rules(await withCancel(SPACED_PREDICATE)), [
    ".github/workflows/ci.yml:concurrency-cancel-missing",
  ]);

  assert.deepEqual(rules(await withCancel(CLAUSE_DROPPED_PREDICATE)), [
    ".github/workflows/ci.yml:concurrency-cancel-missing",
  ]);
});

test("group-only string shorthand drifts and lacks cancellation", async () => {
  assert.deepEqual(rules(await auditCi("concurrency: my-static-group\n")), [
    ".github/workflows/ci.yml:concurrency-cancel-missing",
    ".github/workflows/ci.yml:concurrency-group-drift",
  ]);
});

test("array concurrency is malformed", async () => {
  assert.deepEqual(rules(await auditCi("concurrency:\n  - group: a\n")), [
    ".github/workflows/ci.yml:concurrency-malformed",
  ]);
});

test("an extra key on the canonical block is flagged", async () => {
  assert.deepEqual(rules(await auditCi(`${CANONICAL}  queue: max\n`)), [
    ".github/workflows/ci.yml:concurrency-extra-keys",
  ]);
});

test("a delegated-job-level exception waives the missing top-level block", async () => {
  const findings = await auditWorkflow(
    "claude-review.yml",
    workflow("on: pull_request"),
    delegatedException(
      "claude-review.yml",
      "Concurrency is enforced at job level in the reusable it calls.",
    ),
  );
  assert.deepEqual(findings, []);
});

test("an exception with an invalid workflow path names that path", async () => {
  const root = await repository({
    config: {
      schemaVersion: 1,
      exceptions: {
        "claude-review.yml": { reason: "delegated-job-level", justification: "Job level." },
      },
    },
    workflows: {},
  });
  await assert.rejects(
    auditRepository({ root }),
    /^ConfigurationError: concurrency policy\.exceptions\.claude-review\.yml must match pattern/u,
  );
});

test("an exception on an already-conformant workflow is unconsumed drift", async () => {
  const findings = await auditWorkflow(
    "ci.yml",
    workflow("on: pull_request", CANONICAL),
    delegatedException("ci.yml", "Unnecessary because the workflow already conforms."),
  );
  assert.deepEqual(rules(findings), [".github/workflows/ci.yml:exception-inventory-drift"]);
});

test("an exception does not license a present non-canonical block", async () => {
  const findings = await auditWorkflow(
    "claude-review.yml",
    workflow("on: pull_request", REF_BLOCK),
    delegatedException(
      "claude-review.yml",
      "Delegates to a reusable but also carries a stray top-level block.",
    ),
  );
  assert.deepEqual(rules(findings), [
    ".github/workflows/claude-review.yml:concurrency-group-drift",
    ".github/workflows/claude-review.yml:exception-inventory-drift",
  ]);
});

test("an exception on a missing or non-pull-request workflow is drift", async () => {
  const missing = await repository({
    config: delegatedException("ghost.yml", "No such workflow."),
  });
  assert.deepEqual(rules(await auditRepository({ root: missing })), [
    ".github/workflows/ghost.yml:exception-inventory-drift",
  ]);
  const nonPrFindings = await auditWorkflow(
    "release.yml",
    workflow("on:\n  push:\n    tags: ['v*']"),
    delegatedException("release.yml", "Not pull-request-triggered."),
  );
  assert.deepEqual(rules(nonPrFindings), [
    ".github/workflows/release.yml:exception-inventory-drift",
  ]);
});

test("an unparsable workflow fails closed", async () => {
  const findings = await auditWorkflow("ci.yml", "on: pull_request\nfoo: 1\nfoo: 2\n");
  assert.deepEqual(rules(findings), [".github/workflows/ci.yml:workflow-unparsable"]);
});

function supportsSymlinks() {
  const probe = mkdtempSync(path.join(tmpdir(), "symlink-probe-"));
  try {
    symlinkSync("target", path.join(probe, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

if (supportsSymlinks()) {
  test("workflow symlinks are forbidden", async () => {
    const root = await repository({
      workflows: { "real.yml": workflow("on: pull_request", CANONICAL) },
    });
    await symlink(
      path.join(root, ".github", "workflows", "real.yml"),
      path.join(root, ".github", "workflows", "link.yml"),
    );
    const findings = await auditRepository({ root });
    assert.deepEqual(
      findings
        .filter((item) => item.file === ".github/workflows/link.yml")
        .map((item) => item.rule),
      ["workflow-unparsable"],
    );
  });
}

test("a workflow with an alias is a finding", async () => {
  const findings = await auditCi(`env:\n  A: &value one\n  B: *value\n${CANONICAL}`);
  assert.deepEqual(rules(findings), [".github/workflows/ci.yml:workflow-unparsable"]);
});

test("an exception for a workflow that cannot be parsed adds no drift finding", async () => {
  const root = await repository({
    config: {
      schemaVersion: 1,
      exceptions: {
        ".github/workflows/ci.yml": {
          reason: "delegated-job-level",
          justification: "Each job sets its own concurrency.",
        },
      },
    },
    workflows: { "ci.yml": "on: [" },
  });
  const findings = await auditRepository({ root });
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["workflow-unparsable"],
  );
});

test("an unknown exception reason fails closed at schema time", async () => {
  const root = await repository({
    config: {
      schemaVersion: 1,
      exceptions: {
        ".github/workflows/ci.yml": { reason: "because-i-said-so", justification: "nope" },
      },
    },
    workflows: { "ci.yml": workflow("on: pull_request") },
  });
  await assert.rejects(auditRepository({ root }), (error) => error instanceof ConfigurationError);
});

test("an unknown config key and a missing justification fail closed", async () => {
  const extraKey = await repository({
    config: { schemaVersion: 1, exceptions: {}, extra: true },
  });
  await assert.rejects(
    auditRepository({ root: extraKey }),
    (error) => error instanceof ConfigurationError,
  );
  const noJustification = await repository({
    config: {
      schemaVersion: 1,
      exceptions: { ".github/workflows/ci.yml": { reason: "delegated-job-level" } },
    },
    workflows: { "ci.yml": workflow("on: pull_request") },
  });
  await assert.rejects(
    auditRepository({ root: noJustification }),
    (error) => error instanceof ConfigurationError,
  );
});

test("the command line exits 0 on info findings and 1 on blocking findings", async () => {
  const analyzer = path.join(import.meta.dirname, "concurrency-policy.mjs");
  const run = (root) =>
    new Promise((resolve) => {
      execFile(process.execPath, [analyzer, "--root", root, "--json"], (error, stdout) =>
        resolve({ code: error === null ? 0 : error.code, stdout }),
      );
    });

  const infoOnly = await repository({
    workflows: { "ci.yml": workflow("on: pull_request", branchedFolded("github.ref")) },
  });
  const passed = await run(infoOnly);
  assert.equal(passed.code, 0);
  const passedReport = JSON.parse(passed.stdout);
  assert.equal(passedReport.ok, true);
  assert.deepEqual(passedReport.findings, [
    {
      level: "info",
      rule: "concurrency-group-fallback",
      file: ".github/workflows/ci.yml",
      message:
        "top-level concurrency.group is the branched form with fallback term `github.ref`, so " +
        "push and schedule runs collapse into one group per ref",
      fallback: "github.ref",
    },
  ]);

  const drifted = await repository({
    workflows: { "ci.yml": workflow("on: pull_request", branchedSingleLine("github.head_ref")) },
  });
  const failed = await run(drifted);
  assert.equal(failed.code, 1);
  assert.equal(JSON.parse(failed.stdout).ok, false);
});

test("duplicate JSON members in the config fail closed", () => {
  assert.throws(
    () => parseUniqueJson('{"schemaVersion":1,"schemaVersion":1}', "config at /tmp/c.json"),
    (error) => error instanceof ConfigurationError && error.message.includes("duplicate"),
  );
});
