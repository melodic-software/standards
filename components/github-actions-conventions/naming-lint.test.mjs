import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  ConfigurationError,
  checkActivityName,
  checkJobName,
  checkStepName,
  formatAnnotation,
  lintRepository,
  loadVocabulary,
  parseArguments,
  parseSlotName,
  titleCaseName,
  validateVocabulary,
} from "./naming-lint.mjs";

const HERE = import.meta.dirname;
const ANALYZER = path.join(HERE, "naming-lint.mjs");
const vocabulary = await loadVocabulary();
const readJson = async (name) => JSON.parse(await readFile(path.join(HERE, name), "utf8"));
const temporaryRoots = [];

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { recursive: true, force: true })));
});

function workflow(name, jobIds) {
  const written =
    typeof name === "string" ? titleCaseName(name, vocabulary.displayWords) : name?.raw;
  const header = written === undefined ? "" : `name: ${written}\n`;
  const siblings = jobIds.filter((id) => id !== "ci-status");
  const jobs = jobIds
    .map((id) => {
      const isGateStatus =
        name === "pr-require-checks" && id === "ci-status" && siblings.length > 0;
      const ifLine =
        name === "pr-require-checks" && id === "ci-status" ? `    if: \${{ !cancelled() }}\n` : "";
      const needsLine = isGateStatus ? `    needs: [${siblings.join(", ")}]\n` : "";
      const stepLine = isGateStatus
        ? `      - name: Aggregate results\n        run: echo "\${{ join(needs.*.result, ' ') }}"\n`
        : `      - name: Run it\n        run: "true"\n`;
      return (
        `  ${id}:\n    name: ${titleCaseName(id, vocabulary.displayWords)}\n` +
        `${ifLine}    runs-on: ubuntu-24.04\n${needsLine}    steps:\n${stepLine}`
      );
    })
    .join("");
  return `${header}on: pull_request\npermissions: {}\njobs:\n${jobs}`;
}

const action = (
  directory,
) => `name: ${titleCaseName(directory.split("/").at(-1), vocabulary.displayWords)}
description: Fixture action.
runs:
  using: composite
  steps:
    - name: Run it
      run: "true"
      shell: bash
`;

async function repository({ workflows = {}, actions = [] }) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  for (const [file, source] of Object.entries(workflows)) {
    await writeFile(path.join(root, ".github", "workflows", file), source);
  }
  const sources = Array.isArray(actions)
    ? Object.fromEntries(actions.map((directory) => [directory, action(directory)]))
    : actions;
  for (const [directory, source] of Object.entries(sources)) {
    await mkdir(path.join(root, ".github", "actions", directory), { recursive: true });
    await writeFile(path.join(root, ".github", "actions", directory, "action.yml"), source);
  }
  return root;
}

const runAnalyzer = (analyzer, args) =>
  new Promise((resolve) => {
    execFile(process.execPath, [analyzer, ...args], (error, stdout, stderr) =>
      resolve({ code: error === null ? 0 : error.code, stdout, stderr }),
    );
  });

const summary = (findings) => findings.map(({ level, rule, file }) => `${level} ${rule} ${file}`);

test("a repository that follows the conventions has no findings in enforcing mode", async () => {
  const root = await repository({
    workflows: {
      "pr-require-checks.yml": workflow("pr-require-checks", [
        "pr-run-checks",
        "check-links",
        "shellcheck",
        "ci-status",
      ]),
      "pr-review.yml": workflow("pr-review", ["pr-review"]),
      "pr-run-checks-go.yml": workflow("pr-run-checks-go", ["check-linux"]),
      "post-merge-detect-silent-revert.yml": workflow("post-merge-detect-silent-revert", [
        "detect-silent-revert",
      ]),
      "intake-triage.yml": workflow("intake-triage", ["claude"]),
    },
    actions: [
      "pr-require-checks/aggregate-results",
      "pr-review/claude",
      "publish-stage-telemetry",
      "shellcheck",
    ],
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("each convention breach is reported under its own rule", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": workflow("ci", ["ci-status"]),
      "pr-gatekeep.yml": workflow("pr-gatekeep", ["check"]),
      "pr-review.yml": workflow({ raw: "Claude Review" }, [
        "Build_Test",
        "pr-section-drift",
        "security-review",
      ]),
      "pr-require-checks.yml": workflow("pr-require-checks", ["check-links"]),
      "maintenance-sync-standards.yml": workflow(undefined, ["maintenance-sync-standards"]),
      "pr-review-security.yml": "jobs: [unclosed\n",
    },
    actions: [
      "comment-hygiene",
      "Check_Thing",
      "ci-status/aggregate-results",
      "pr-require-checks/results",
      "pr-require-checks/check-contract/extra",
    ],
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(summary(findings).sort(), [
    "error action-directory .github/actions/Check_Thing/action.yml",
    "error action-directory .github/actions/ci-status/aggregate-results/action.yml",
    "error action-directory .github/actions/comment-hygiene/action.yml",
    "error action-directory .github/actions/pr-require-checks/check-contract/extra/action.yml",
    "error action-directory .github/actions/pr-require-checks/results/action.yml",
    "error gate-ci-status .github/workflows/pr-require-checks.yml",
    "error job-id-kebab .github/workflows/pr-review.yml",
    "error workflow-filename .github/workflows/ci.yml",
    "error workflow-filename .github/workflows/pr-gatekeep.yml",
    "error workflow-name .github/workflows/maintenance-sync-standards.yml",
    "error workflow-name .github/workflows/pr-review.yml",
    "error workflow-unparsable .github/workflows/pr-review-security.yml",
    "warning job-id-stage-word .github/workflows/pr-review.yml",
    "warning job-id-verb-first .github/workflows/pr-review.yml",
  ]);
  const kebab = findings.find((item) => item.rule === "job-id-kebab");
  assert.equal(kebab.line, 5);
});

test("advisory mode reports the same findings as warnings and exits 0", async () => {
  const root = await repository({ workflows: { "ci.yml": workflow("ci", ["ci-status"]) } });
  const findings = await lintRepository({ root, vocabulary, mode: "advisory" });
  assert.deepEqual(summary(findings), ["warning workflow-filename .github/workflows/ci.yml"]);

  const run = (mode) =>
    runAnalyzer(ANALYZER, ["--root", root, "--mode", mode, "--format", "github"]);
  const advisory = await run("advisory");
  assert.equal(advisory.code, 0);
  assert.match(advisory.stdout, /^::warning file=\.github\/workflows\/ci\.yml,line=1,/mu);
  const enforcing = await run("enforcing");
  assert.equal(enforcing.code, 1);
  assert.match(enforcing.stdout, /^::error file=\.github\/workflows\/ci\.yml,line=1,/mu);
});

test("annotations escape the characters the workflow command syntax reserves", () => {
  assert.equal(
    formatAnnotation({
      level: "error",
      rule: "workflow-name",
      file: "a,b:c.yml",
      line: 3,
      message: "50%\nnext",
    }),
    "::error file=a%2Cb%3Ac.yml,line=3,title=naming-lint workflow-name::50%25%0Anext",
  );
});

const NAME_EXEMPTION = {
  path: ".github/workflows/release-deploy-oidc-negative-test.yml",
  repository: "melodic-software/github-iac",
  rules: ["workflow-name"],
  expectedName: "release-deployx",
  reason: "Test fixture: a recorded workflow-name exception.",
};
const lintExempting = (root, repository = "melodic-software/github-iac") =>
  lintRepository({
    root,
    vocabulary: { ...vocabulary, exemptions: [NAME_EXEMPTION] },
    mode: "enforcing",
    repository,
  });

test("a recorded workflow-name exception applies only in its repository", async () => {
  const root = await repository({
    workflows: {
      "release-deploy-oidc-negative-test.yml": workflow({ raw: "release-deployx" }, ["test"]),
    },
  });
  assert.deepEqual(await lintExempting(root), []);
  const elsewhere = await lintExempting(root, "melodic-software/medley");
  assert.deepEqual(summary(elsewhere), [
    "error workflow-name .github/workflows/release-deploy-oidc-negative-test.yml",
  ]);
});

test("the recorded exception is exact: neither the stem nor a Title Case form passes", async () => {
  for (const name of [
    "release-deploy-oidc-negative-test",
    "Release Deploy Oidc Negative Test",
    "Release Deployx",
  ]) {
    const root = await repository({
      workflows: {
        "release-deploy-oidc-negative-test.yml": workflow({ raw: name }, ["test"]),
      },
    });
    const findings = await lintExempting(root);
    assert.deepEqual(
      summary(findings),
      ["error workflow-name .github/workflows/release-deploy-oidc-negative-test.yml"],
      name,
    );
    assert.match(findings[0].message, /recorded exception `release-deployx`/u);
  }
});

test("a stem's Title Case form capitalizes each word and upper-cases the acronyms", () => {
  for (const [stem, expected] of [
    ["pr-run-checks-go", "PR Run Checks Go"],
    ["maintenance-check-ci-status", "Maintenance Check CI Status"],
    ["post-merge-detect-silent-revert", "Post Merge Detect Silent Revert"],
    ["work-check-api-wip", "Work Check API WIP"],
    ["release-deploy-oidc", "Release Deploy OIDC"],
    ["release-publish-nuget-dotnet", "Release Publish NuGet .NET"],
    ["check-links-online", "Check Links Online"],
    ["sync-standards", "Sync Standards"],
    ["_execute-agent", "Execute Agent"],
    ["_pr-helper", "PR Helper"],
  ]) {
    assert.equal(titleCaseName(stem, vocabulary.displayWords), expected);
  }
});

test("a workflow name is the stem's Title Case form, and nothing else", async () => {
  const passing = await repository({
    workflows: {
      "pr-review-security.yml": workflow({ raw: "PR Review Security" }, ["pr-review-security"]),
    },
  });
  assert.deepEqual(await lintRepository({ root: passing, vocabulary, mode: "enforcing" }), []);
  for (const name of [
    "pr-review-security",
    "Pr Review Security",
    "pr review security",
    "PR-Review-Security",
  ]) {
    const root = await repository({
      workflows: { "pr-review-security.yml": workflow({ raw: name }, ["pr-review-security"]) },
    });
    const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
    assert.deepEqual(
      summary(findings),
      ["error workflow-name .github/workflows/pr-review-security.yml"],
      name,
    );
    assert.match(findings[0].message, /Title Case form of the file stem, `PR Review Security`/u);
  }
});

test("a job name is Title Case, and an expression keeps its place", () => {
  for (const name of [
    "Check Links",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "Drift (${{ matrix.skill }})",
    "PR Review / Claude",
    "Lint Markdown With markdownlint",
    "Test 2",
  ]) {
    assert.equal(checkJobName("check-links", name, vocabulary), undefined, name);
  }
  for (const [name, pattern] of [
    [undefined, /has no `name:`; .* `Check Links`/u],
    ["check-links", /not Title Case \(`check-links`\)/u],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    ["drift (${{ matrix.skill }})", /not Title Case \(`drift`\)/u],
    ["Build and Test", /not Title Case \(`and`\)/u],
  ]) {
    assert.match(checkJobName("check-links", name, vocabulary) ?? "", pattern, String(name));
  }
});

test("the required job is named CI Status", () => {
  assert.equal(checkJobName("ci-status", "CI Status", vocabulary), undefined);
  assert.match(checkJobName("ci-status", "Ci Status", vocabulary), /exactly `CI Status`/u);
  assert.match(checkJobName("ci-status", "Required Checks", vocabulary), /exactly `CI Status`/u);
});

test("a recorded exception fixes a job's name", () => {
  const withException = {
    ...vocabulary,
    jobNameExceptions: [{ jobId: "legacy-gate", name: "legacy", reason: "test" }],
  };
  assert.equal(checkJobName("legacy-gate", "legacy", withException), undefined);
  assert.match(
    checkJobName("legacy-gate", "Legacy Gate", withException),
    /recorded exception .* exactly `legacy`/u,
  );
});

test("a step name is sentence case", () => {
  for (const name of [
    "Set up job",
    "Set up Node",
    "Install and verify the Claude Code CLI",
    "Authenticate to Pulumi Cloud",
    "Check the lanes App's token",
    "Validate against the JSON schema",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "Publish the GitHub release with ${{ inputs.Tag }}",
    "Check the `Code Review Rules` section",
    "shellcheck (zero findings)",
    "linux-x64 publish serves the dashboard",
    "Set up Node.js",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "${{ matrix.os }} smoke test",
    "`npm` install",
  ]) {
    assert.equal(checkStepName(name, vocabulary), undefined, name);
  }
  for (const [name, pattern] of [
    ["Install Pinned Tools", /`Pinned`, `Tools` is capitalized/u],
    ["Create tag + GitHub Release", /`Release` is capitalized/u],
    ["install the tools", /must start with a capital letter/u],
    ["Claude Code Review", /`Review` is capitalized/u],
    ["Pulumi Cloud Deploy", /`Deploy` is capitalized/u],
    ["Review the Code", /`Code` is capitalized/u],
  ]) {
    assert.match(checkStepName(name, vocabulary) ?? "", pattern, name);
  }
});

test("display-name findings report at displayNameLevel; action names are errors", async () => {
  const root = await repository({
    workflows: {
      "pr-review.yml":
        "name: PR Review\non: pull_request\npermissions: {}\njobs:\n" +
        '  pr-review:\n    runs-on: ubuntu-24.04\n    steps:\n      - name: Run The Review\n        run: "true"\n',
    },
    actions: {
      "check-links":
        'name: check-links\nruns:\n  using: composite\n  steps:\n    - name: Check Every Link\n      run: "true"\n      shell: bash\n',
      "detect-changes": "jobs: [unclosed\n",
    },
  });
  for (const level of ["warning", "error"]) {
    const findings = await lintRepository({
      root,
      vocabulary: { ...vocabulary, displayNameLevel: level },
      mode: "enforcing",
    });
    assert.deepEqual(summary(findings), [
      "error action-name .github/actions/check-links/action.yml",
      `${level} step-name .github/actions/check-links/action.yml`,
      "error action-unparsable .github/actions/detect-changes/action.yml",
      `${level} job-name .github/workflows/pr-review.yml`,
      `${level} step-name .github/workflows/pr-review.yml`,
    ]);
  }
});

test("slot names the pull request pipeline model relies on parse as stage plus function", () => {
  // cant-fail-ok: pipeline slot names are the contract the Automation Lanes model refers to.
  for (const name of [
    "pr-audit-workflows",
    "pr-run-checks",
    "pr-require-checks",
    "pr-review",
    "pr-review-security",
    "pr-verify",
    "pr-explain",
    "pr-unblock",
    "pr-merge",
    "pr-automerge",
    "post-merge-verify",
    "post-merge-sweep-comments",
    "post-merge-detect-silent-revert",
  ]) {
    assert.notEqual(parseSlotName(name, vocabulary).function, undefined, name);
  }
  assert.deepEqual(parseSlotName("pr-run-checks-go", vocabulary), {
    stage: "pr",
    function: "run-checks",
    modifier: "go",
  });
  assert.equal(parseSlotName("pr-gatekeep", vocabulary).function, undefined);
  for (const retired of ["pr-update", "pr-fix-ci", "pr-address-feedback"]) {
    assert.equal(parseSlotName(retired, vocabulary).function, undefined, retired);
  }
});

test("activity names follow the grammar", () => {
  for (const name of [
    "simplify",
    "fix-docs",
    "run-tests",
    "claude",
    "check-intent",
    "address-feedback",
    "merge",
    "simplify#diff",
    "check-release-readiness",
  ]) {
    assert.equal(checkActivityName(name, vocabulary), undefined, name);
  }
  assert.match(checkActivityName("pr-explainer", vocabulary), /stage word `pr`/u);
  assert.match(checkActivityName("intent-check", vocabulary), /accepted verb/u);
  assert.match(checkActivityName("simplify#bogus", vocabulary), /mode `bogus`/u);
  assert.match(checkActivityName("claude#bogus", vocabulary), /mode `bogus`/u);
  assert.equal(checkActivityName("claude#diff", vocabulary), undefined);
  assert.match(checkActivityName("Fix_Docs", vocabulary), /does not match/u);
});

test("vocabulary.json matches its schema", async () => {
  const ajv = new Ajv2020({ strict: true, validateFormats: false });
  ajv.addSchema(await readJson("../../schemas/v1/domain-enums.schema.json"));
  const validate = ajv.compile(await readJson("vocabulary.schema.json"));
  assert.equal(
    validate(await readJson("vocabulary.json")),
    true,
    `vocabulary.json: ${ajv.errorsText(validate.errors)}`,
  );
});

test("the vocabulary loader rejects cross-field drift the schema cannot express", async () => {
  const base = await readJson("vocabulary.json");
  const clone = () => structuredClone(base);

  const unknownStage = clone();
  unknownStage.functions.deploy = [];
  assert.throws(() => validateVocabulary(unknownStage), ConfigurationError);

  const nounFunction = clone();
  nounFunction.functions.pr.push({ name: "gate", status: "in-use" });
  assert.throws(() => validateVocabulary(nounFunction), /accepted verb/u);

  const nameWithoutValue = clone();
  const { expectedName: _dropped, ...withoutValue } = NAME_EXEMPTION;
  nameWithoutValue.exemptions.push(withoutValue);
  assert.throws(() => validateVocabulary(nameWithoutValue), /expectedName/u);

  const badShape = clone();
  badShape.stages[0].name = "Intake";
  assert.throws(() => validateVocabulary(badShape), /vocabulary.schema.json/u);

  const duplicateFunction = clone();
  duplicateFunction.functions.pr.push({ name: "run-checks", status: "reserved" });
  assert.throws(() => validateVocabulary(duplicateFunction), /twice under pr/u);

  for (const field of ["apps", "activityGrammar", "privateWorkflows"]) {
    const badPattern = clone();
    badPattern[field].pattern = "^[a-z";
    assert.throws(
      () => validateVocabulary(badPattern),
      (error) =>
        error instanceof ConfigurationError &&
        error.message.includes(`${field}.pattern is not a valid regular expression`),
    );
  }
});

test("a malformed vocabulary file is a configuration error that names the file", async () => {
  const root = await repository({});
  const file = path.join(root, "vocabulary.json");
  await writeFile(file, `{"stages": 'x'}`);
  await assert.rejects(
    loadVocabulary(file),
    (error) => error instanceof ConfigurationError && error.message.includes(file),
  );
});

test("a missing vocabulary schema exits 2, not 1", async () => {
  const copy = await repository({});
  for (const name of [
    "naming-lint.mjs",
    "ci-status-needs.mjs",
    "platform-boundary.mjs",
    "vocabulary-validation.mjs",
    "vocabulary.json",
  ]) {
    await writeFile(path.join(copy, name), await readFile(path.join(HERE, name)));
  }
  await symlink(path.join(HERE, "node_modules"), path.join(copy, "node_modules"), "dir");
  const result = await runAnalyzer(path.join(copy, "naming-lint.mjs"), ["--root", copy]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /vocabulary\.schema\.json/u);
});

test("the README stage table lists the vocabulary's stages in order", async () => {
  const readme = await readFile(path.join(HERE, "README.md"), "utf8");
  const table = readme.split("<!-- stages:begin -->")[1]?.split("<!-- stages:end -->")[0];
  assert.ok(table, "README.md must carry the stages:begin/stages:end markers");
  const rows = [...table.matchAll(/^\| `([^`]+)` \| (.+) \|$/gmu)].map((match) => ({
    name: match[1],
    purpose: match[2],
  }));
  assert.deepEqual(rows, vocabulary.stages);
});

test("bad arguments are configuration errors", () => {
  assert.throws(() => parseArguments(["--mode", "strict"], {}), ConfigurationError);
  assert.throws(() => parseArguments(["--format", "xml"], {}), ConfigurationError);
  assert.equal(parseArguments([], { GITHUB_ACTIONS: "true" }).format, "github");
  assert.equal(parseArguments([], {}).format, "text");
});

test("step names inside parallel blocks are checked recursively", async () => {
  const root = await repository({
    workflows: {
      "pr-run-checks.yml": `name: PR Run Checks
on: pull_request
permissions: {}
jobs:
  check:
    name: Check
    runs-on: ubuntu-24.04
    steps:
      - parallel:
          - name: Run unit tests
            run: "true"
          - name: Run Bad Title Case
            run: "true"
          - parallel:
              - name: lowercase start
                run: "true"
`,
    },
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map(({ rule, line }) => ({ rule, line })),
    [
      { rule: "step-name", line: 12 },
      { rule: "step-name", line: 15 },
    ],
  );
});

test("utility capabilities pass workflow_call enforcing lint while deleted legacy stage prefixes fail", async () => {
  const root = await repository({
    workflows: {
      "check-links-online.yml": `name: Check Links Online
on: workflow_call
permissions: {}
jobs:
  check-links:
    name: Check Links
    runs-on: ubuntu-24.04
    steps:
      - name: Run check
        run: "true"
`,
      "sync-standards.yml": `name: Sync Standards
on: workflow_call
permissions: {}
jobs:
  sync-standards:
    name: Sync Standards
    runs-on: ubuntu-24.04
    steps:
      - name: Run sync
        run: "true"
`,
      "unknown-checks.yml": workflow("unknown-checks", ["check-links"]),
    },
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(summary(findings), [
    "error workflow-filename .github/workflows/unknown-checks.yml",
  ]);
});

test("private nested reusable workflows pass with leading underscore kebab-case and workflow_call only", async () => {
  const root = await repository({
    workflows: {
      "_execute-agent.yml": `name: Execute Agent
on:
  workflow_call:
    inputs:
      role:
        required: true
        type: string
permissions: {}
jobs:
  claude:
    name: Claude
    runs-on: ubuntu-24.04
    steps:
      - name: Run the leg
        run: "true"
`,
      "_run-scalar.yml": `name: Run Scalar
on: workflow_call
permissions: {}
jobs:
  check-links:
    name: Check Links
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
      "_pr-helper.yml": `name: PR Helper
on:
  - workflow_call
permissions: {}
jobs:
  check-links:
    name: Check Links
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    },
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("private workflows reject invalid filenames, names, and non-workflow_call triggers", async () => {
  const privateDoc = (name, onBlock) =>
    `name: ${name}\n${onBlock}permissions: {}\njobs:\n  claude:\n    name: Claude\n    runs-on: ubuntu-24.04\n    steps:\n      - name: Run it\n        run: "true"\n`;

  const root = await repository({
    workflows: {
      "_.yml": privateDoc("", "on: workflow_call\n"),
      "__double.yml": privateDoc("Double", "on: workflow_call\n"),
      "_Execute-Agent.yml": privateDoc("Execute Agent", "on: workflow_call\n"),
      "_execute_agent.yml": privateDoc("Execute_agent", "on: workflow_call\n"),
      "_1-leg.yml": privateDoc("1 Leg", "on: workflow_call\n"),
      "_bad-name.yml": privateDoc("_Bad Name", "on: workflow_call\n"),
      "_trigger-scalar.yml": privateDoc("Trigger Scalar", "on: pull_request\n"),
      "_trigger-seq.yml": privateDoc(
        "Trigger Seq",
        "on:\n  - workflow_call\n  - workflow_dispatch\n",
      ),
      "_trigger-map.yml": privateDoc("Trigger Map", "on:\n  workflow_call: {}\n  push: {}\n"),
      "_trigger-missing.yml": privateDoc("Trigger Missing", ""),
      "_trigger-empty.yml": privateDoc("Trigger Empty", "on: []\n"),
      "_trigger-dup.yml": privateDoc("Trigger Dup", "on: workflow_call\non: workflow_dispatch\n"),
      "_trigger-merge.yml": `name: Trigger Merge
x-triggers: &t
  workflow_dispatch: {}
on:
  <<: *t
  workflow_call: {}
permissions: {}
jobs:
  claude:
    name: Claude
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
      "_trigger-alias.yml": `name: Trigger Alias
x-triggers: &t
  workflow_call: {}
on: *t
permissions: {}
jobs:
  claude:
    name: Claude
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    },
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(summary(findings).sort(), [
    "error workflow-filename .github/workflows/_.yml",
    "error workflow-filename .github/workflows/_1-leg.yml",
    "error workflow-filename .github/workflows/_Execute-Agent.yml",
    "error workflow-filename .github/workflows/__double.yml",
    "error workflow-filename .github/workflows/_execute_agent.yml",
    "error workflow-name .github/workflows/_.yml",
    "error workflow-name .github/workflows/_bad-name.yml",
    "error workflow-private-trigger .github/workflows/_trigger-alias.yml",
    "error workflow-private-trigger .github/workflows/_trigger-empty.yml",
    "error workflow-private-trigger .github/workflows/_trigger-map.yml",
    "error workflow-private-trigger .github/workflows/_trigger-merge.yml",
    "error workflow-private-trigger .github/workflows/_trigger-missing.yml",
    "error workflow-private-trigger .github/workflows/_trigger-scalar.yml",
    "error workflow-private-trigger .github/workflows/_trigger-seq.yml",
    "error workflow-unparsable .github/workflows/_trigger-dup.yml",
  ]);
  const badName = findings.find((item) => item.file === ".github/workflows/_bad-name.yml");
  assert.match(badName.message, /Title Case form of the file stem, `Bad Name`/u);
  const triggerMap = findings.find((item) => item.file === ".github/workflows/_trigger-map.yml");
  assert.equal(triggerMap.line, 2);
  assert.match(triggerMap.message, /found `push`/u);
});

test("pr-require-checks enforces ci-status.needs completeness, duplicates, unknown ids, and aggregation", async () => {
  const makeGate = ({
    needsBlock,
    stepBlock,
    ifBlock = `    if: \${{ !cancelled() }}\n`,
  }) => `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  check-lint:
    name: Check Lint
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  check-test:
    name: Check Test
    runs-on: ubuntu-24.04
    steps:
      - name: Run test
        run: "true"
  ci-status:
    name: CI Status
${ifBlock}    runs-on: ubuntu-24.04
${needsBlock}    steps:
${stepBlock}`;

  const defaultStep = `      - name: Aggregate results\n        run: echo "\${{ join(needs.*.result, ' ') }}"\n`;

  const goodFlow = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-test]\n",
        stepBlock: defaultStep,
      }),
    },
  });
  assert.deepEqual(await lintRepository({ root: goodFlow, vocabulary, mode: "enforcing" }), []);

  const goodBlock = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs:\n      - check-lint\n      - check-test\n",
        stepBlock: `      - name: Check bare expression\n        if: contains(needs.*.result, 'failure')\n        run: "true"\n`,
      }),
    },
  });
  assert.deepEqual(await lintRepository({ root: goodBlock, vocabulary, mode: "enforcing" }), []);

  const goodToJson = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-test]\n",
        stepBlock: `      - name: Inspect needs\n        env:\n          LANES: \${{ toJSON(needs) }}\n        run: echo "$LANES"\n`,
      }),
    },
  });
  assert.deepEqual(await lintRepository({ root: goodToJson, vocabulary, mode: "enforcing" }), []);

  const goodExplicit = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-test]\n",
        stepBlock: `      - name: Report results\n        env:\n          RESULTS: \${{ needs.check-lint.result }} \${{ needs['check-test'].result }}\n        run: echo "$RESULTS"\n`,
      }),
    },
  });
  assert.deepEqual(await lintRepository({ root: goodExplicit, vocabulary, mode: "enforcing" }), []);

  const badPartialExplicit = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-test]\n",
        stepBlock: `      - name: Partial results\n        env:\n          RESULTS: \${{ needs.check-lint.result }}\n        run: echo "$RESULTS"\n`,
      }),
    },
  });
  const partialFindings = await lintRepository({
    root: badPartialExplicit,
    vocabulary,
    mode: "enforcing",
  });
  assert.deepEqual(
    partialFindings.map((item) => item.rule),
    ["gate-ci-status-aggregation"],
  );
  assert.match(partialFindings[0].message, /`check-test`/);

  const badFakeLiterals = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-test]\n",
        stepBlock: `      - name: Fake literal\n        run: echo "\${{ 'toJSON(needs) needs.check-lint.result needs.check-test.result' }}"\n`,
      }),
    },
  });
  assert.deepEqual(
    (await lintRepository({ root: badFakeLiterals, vocabulary, mode: "enforcing" })).map(
      (item) => item.rule,
    ),
    ["gate-ci-status-aggregation"],
  );

  const badAll = await repository({
    workflows: {
      "pr-require-checks.yml": makeGate({
        needsBlock: "    needs: [check-lint, check-lint, ghost-job]\n",
        stepBlock: `      - name: Fake literal\n        run: echo "\${{ 'needs.*.result' }}"\n`,
      }),
    },
  });
  const findings = await lintRepository({ root: badAll, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map((item) => item.rule).sort((a, b) => a.localeCompare(b)),
    [
      "gate-ci-status-aggregation",
      "gate-ci-status-needs-duplicate",
      "gate-ci-status-needs-missing",
      "gate-ci-status-needs-unknown",
    ],
  );
});

test("declarative .github/naming-lint.json exempts advisory jobs and rejects drift or invalid config", async () => {
  const gate = `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  check-lint:
    name: Check Lint
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  check-advisory:
    name: Check Advisory
    runs-on: ubuntu-24.04
    steps:
      - name: Run advisory
        run: "true"
  ci-status:
    name: CI Status
    if: \${{ !cancelled() }}
    runs-on: ubuntu-24.04
    needs: check-lint
    steps:
      - name: Aggregate results
        run: echo "\${{ join(needs.*.result, ' ') }}"
`;
  const root = await repository({ workflows: { "pr-require-checks.yml": gate } });
  await writeFile(
    path.join(root, ".github", "naming-lint.json"),
    JSON.stringify({
      schemaVersion: 1,
      advisoryJobs: [{ jobId: "check-advisory", reason: "Observation-only rollout" }],
    }),
  );
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);

  await writeFile(
    path.join(root, ".github", "naming-lint.json"),
    JSON.stringify({
      schemaVersion: 1,
      advisoryJobs: [
        { jobId: "check-lint", reason: "Already gated" },
        { jobId: "missing-job", reason: "No longer exists" },
      ],
    }),
  );
  const driftFindings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    driftFindings.map((item) => item.rule).sort((a, b) => a.localeCompare(b)),
    [
      "gate-ci-status-advisory-drift",
      "gate-ci-status-advisory-drift",
      "gate-ci-status-needs-missing",
    ],
  );

  const customConfigRoot = await repository({ workflows: { "pr-require-checks.yml": gate } });
  const customConfigPath = path.join(customConfigRoot, "custom-naming-lint.json");
  await writeFile(
    customConfigPath,
    JSON.stringify({
      schemaVersion: 1,
      advisoryJobs: [{ jobId: "check-advisory", reason: "Explicit --config path test" }],
    }),
  );
  const parsedWithConfig = parseArguments(["--config", customConfigPath]);
  assert.equal(parsedWithConfig.configPath, customConfigPath);
  assert.equal("config" in parsedWithConfig, false);

  const cliResult = await runAnalyzer(ANALYZER, [
    "--root",
    customConfigRoot,
    "--mode",
    "enforcing",
    "--config",
    customConfigPath,
    "--format",
    "json",
  ]);
  assert.equal(cliResult.code, 0, cliResult.stderr || cliResult.stdout);
  assert.equal(JSON.parse(cliResult.stdout).ok, true);

  assert.throws(() => parseArguments(["--config", ""]), ConfigurationError);
  assert.throws(() => parseArguments(["--root", "   "]), ConfigurationError);
});

test("claude-code-plugins bespoke stage-free workflows pass only in claude-code-plugins", async () => {
  const bespokeDoc = (name, onBlock, jobId, jobName) =>
    `name: ${name}\n${onBlock}permissions: {}\njobs:\n  ${jobId}:\n    name: ${jobName}\n    runs-on: ubuntu-24.04\n    steps:\n      - name: Run check\n        run: "true"\n`;
  const root = await repository({
    workflows: {
      "measure-skill-edit.yml": bespokeDoc(
        "Measure Skill Edit",
        "on: workflow_dispatch\n",
        "measure-skill-edit",
        "Measure Skill Edit",
      ),
      "file-demotion-issues.yml": bespokeDoc(
        "File Demotion Issues",
        "on: [workflow_run, workflow_dispatch]\n",
        "file-demotion-issues",
        "File Demotion Issues",
      ),
    },
  });
  assert.deepEqual(
    await lintRepository({
      root,
      repository: "melodic-software/claude-code-plugins",
      vocabulary,
      mode: "enforcing",
    }),
    [],
  );
  const nonCcpFindings = await lintRepository({
    root,
    repository: "melodic-software/standards",
    vocabulary,
    mode: "enforcing",
  });
  assert.deepEqual(summary(nonCcpFindings).sort(), [
    "error workflow-filename .github/workflows/file-demotion-issues.yml",
    "error workflow-filename .github/workflows/measure-skill-edit.yml",
  ]);
});

test("post-merge-warm-caches passes naming-lint with warm verb and post-merge warm-caches function", async () => {
  assert.ok(vocabulary.verbs.includes("warm"), "warm verb must be registered");
  assert.deepEqual(parseSlotName("post-merge-warm-caches", vocabulary), {
    stage: "post-merge",
    function: "warm-caches",
    modifier: undefined,
  });
  const root = await repository({
    workflows: {
      "post-merge-warm-caches.yml": workflow("post-merge-warm-caches", ["warm-caches"]),
    },
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});

test("test-matrix-partition flags overloaded leg/shard and invalid slugs on test jobs at partitionNamingLevel", async () => {
  assert.equal(vocabulary.partitionNamingLevel, "warning");
  const root = await repository({
    workflows: {
      "pr-require-checks.yml": `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  test-bash:
    name: Test Bash (\${{ matrix.leg }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        leg: [0, 1]
    steps:
      - name: Run bash tests
        run: "true"
  test-selection:
    name: Test Selection (\${{ matrix.shard }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        shard: [0, 1]
    steps:
      - name: Run selection tests
        run: "true"
  test-numeric:
    name: Test Numeric (\${{ matrix.partition }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition: [0, "Bad_Slug", "this-partition-slug-is-way-too-long-for-the-limit"]
    steps:
      - name: Run numeric test
        run: "true"
  test-object-bad:
    name: Test Object Bad
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition:
          - { runner: ubuntu-24.04 }
          - { id: "12", runner: ubuntu-24.04 }
    steps:
      - name: Run object test
        run: "true"
  test-valid:
    name: Test Valid (\${{ matrix.partition.id }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        partition:
          - { id: guardrails, runner: ubuntu-24.04 }
          - { id: source-control, runner: ubuntu-24.04 }
    steps:
      - name: Run valid tests
        run: "true"
  test-os:
    name: Test OS (\${{ matrix.os }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
    steps:
      - name: Run os tests
        run: "true"
  run-plugin-evals:
    name: Run Plugin Evals (\${{ matrix.leg }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        leg: [primary, fallback]
    steps:
      - name: Run evals
        run: "true"
  audit-selection:
    name: Audit Selection (\${{ matrix.shard }})
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        shard: ["1/4", "2/4"]
    steps:
      - name: Run manual sweep
        run: "true"
  ci-status:
    name: CI Status
    if: \${{ !cancelled() }}
    runs-on: ubuntu-24.04
    needs: [test-bash, test-selection, test-numeric, test-object-bad, test-valid, test-os, run-plugin-evals, audit-selection]
    steps:
      - name: Aggregate results
        run: echo "\${{ join(needs.*.result, ' ') }}"
`,
    },
  });

  const warningFindings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.equal(
    warningFindings.every(
      (item) => item.rule === "test-matrix-partition" && item.level === "warning",
    ),
    true,
    JSON.stringify(warningFindings),
  );
  assert.equal(warningFindings.length, 8, JSON.stringify(warningFindings));
  assert.equal(
    warningFindings.some((item) => item.message.includes("test-valid")),
    false,
  );
  assert.equal(
    warningFindings.some((item) => item.message.includes("test-os")),
    false,
  );
  assert.equal(
    warningFindings.some((item) => item.message.includes("run-plugin-evals")),
    false,
  );
  assert.equal(
    warningFindings.some((item) => item.message.includes("audit-selection")),
    false,
  );

  const errorFindings = await lintRepository({
    root,
    vocabulary: { ...vocabulary, partitionNamingLevel: "error" },
    mode: "enforcing",
  });
  assert.equal(
    errorFindings.every((item) => item.rule === "test-matrix-partition" && item.level === "error"),
    true,
  );
  assert.equal(errorFindings.length, 8);
});

await import("./wave-0a-cases.mjs");
