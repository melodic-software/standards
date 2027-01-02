import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";

import { FIXTURE_EXEMPTION, loadFixtureVocabulary } from "./fixture-vocabulary.mjs";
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
const vocabulary = await loadFixtureVocabulary();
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

const enforce = (root, options = {}) =>
  lintRepository({ root, vocabulary, mode: "enforcing", ...options });

const oneJobDoc = (
  name,
  onBlock,
  { jobId = "claude", jobName = "Claude", stepName = "Run it" } = {},
) =>
  `${name === undefined ? "" : `name: ${name}\n`}${onBlock}permissions: {}\njobs:\n  ${jobId}:\n    name: ${jobName}\n    runs-on: ubuntu-24.04\n    steps:\n      - name: ${stepName}\n        run: "true"\n`;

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
      "post-merge-sweep-comments.yml": workflow("post-merge-sweep-comments", ["sweep-comments"]),
      "intake-triage.yml": workflow("intake-triage", ["claude"]),
    },
    actions: [
      "pr-require-checks/aggregate-results",
      "pr-review/claude",
      "publish-stage-telemetry",
      "shellcheck",
    ],
  });
  assert.deepEqual(await enforce(root), []);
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
  const findings = await enforce(root);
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
    "warning job-id-lifecycle-phase .github/workflows/pr-review.yml",
    "warning job-id-verb-first .github/workflows/pr-review.yml",
  ]);
  const kebab = findings.find((item) => item.rule === "job-id-kebab");
  assert.equal(kebab.line, 5);
});

test("an unlisted workflow name is told where to list it and what is not a fix", async () => {
  const root = await repository({
    workflows: {
      "plan-gatekeep.yml": workflow("plan-gatekeep", ["check"]),
      "pr-gatekeep.yml": workflow("pr-gatekeep", ["check"]),
      "run-agent-stage.yml": workflow("run-agent-stage", ["check"]),
    },
  });
  const messages = (await enforce(root))
    .filter((item) => item.rule === "workflow-filename")
    .map((item) => item.message);
  assert.equal(messages.length, 3);
  const [plan, pr, capability] = messages.sort();
  assert.match(
    plan,
    /lifecycle phase `plan` \(the lifecycle phase has none yet\)\. Fix: use the lifecycle phase that fits;/u,
  );
  assert.match(pr, /lifecycle phase `pr` \(.*\brequire-checks\b.*\)\. Fix: name the file /u);
  assert.match(capability, /registered capability\. Fix: give the file /u);
  for (const [message, key] of [
    [plan, "functions.plan"],
    [pr, "functions.pr"],
    [capability, "capabilities"],
  ]) {
    assert.ok(
      message.endsWith(
        `first add it to \`${key}\` in components/github-actions-conventions/vocabulary.json in melodic-software/standards. Not a fix: an exemption.`,
      ),
      message,
    );
  }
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
  enforce(root, {
    vocabulary: { ...vocabulary, exemptions: [NAME_EXEMPTION, FIXTURE_EXEMPTION] },
    repository,
  });

test("a recorded workflow-name exception applies only in its repository", async () => {
  const root = await repository({
    workflows: {
      "release-deploy-oidc-negative-test.yml": workflow({ raw: "release-deployx" }, ["test"]),
    },
  });
  assert.deepEqual(await lintExempting(root), []);
  const elsewhere = await lintExempting(root, "melodic-software/provisioning");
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
      workflows: { "release-deploy-oidc-negative-test.yml": workflow({ raw: name }, ["test"]) },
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
    ["post-merge-sweep-comments", "Post Merge Sweep Comments"],
    ["work-check-api-wip", "Work Check API WIP"],
    ["release-deploy-oidc", "Release Deploy OIDC"],
    ["release-publish-nuget-dotnet", "Release Publish NuGet .NET"],
    ["check-links-online", "Check Links Online"],
    ["sync-standards", "Sync Standards"],
    ["pr-test-macos", "PR Test macOS"],
    ["check-gh-release", "Check GH Release"],
    ["_execute-agent", "Execute Agent"],
    ["_pr-helper", "PR Helper"],
    ["_pr-test-macos", "PR Test macOS"],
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
  assert.deepEqual(await enforce(passing), []);
  for (const name of [
    "pr-review-security",
    "Pr Review Security",
    "pr review security",
    "PR-Review-Security",
    "_PR Review Security",
  ]) {
    const root = await repository({
      workflows: { "pr-review-security.yml": workflow({ raw: name }, ["pr-review-security"]) },
    });
    const findings = await enforce(root);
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
    "Test macOS",
    "Check GH CLI",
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
    "Run macOS smoke tests",
    "Authenticate GH CLI",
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
    const findings = await enforce(root, {
      vocabulary: { ...vocabulary, displayNameLevel: level },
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

test("slot names the pull request pipeline model relies on parse as lifecycle phase plus function", () => {
  // cant-fail-ok: pipeline slot names are the contract the Automation Lanes model refers to.
  for (const name of [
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
  ]) {
    assert.notEqual(parseSlotName(name, vocabulary).function, undefined, name);
  }
  assert.deepEqual(parseSlotName("pr-run-checks-go", vocabulary), {
    lifecyclePhase: "pr",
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
  assert.match(checkActivityName("pr-explainer", vocabulary), /lifecycle phase `pr`/u);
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
  nounFunction.functions.pr.push({ name: "gate" });
  assert.throws(() => validateVocabulary(nounFunction), /accepted verb/u);

  const nameWithoutValue = clone();
  const { expectedName: _dropped, ...withoutValue } = NAME_EXEMPTION;
  nameWithoutValue.exemptions.push(withoutValue);
  assert.throws(() => validateVocabulary(nameWithoutValue), /expectedName/u);

  const badShape = clone();
  badShape.lifecyclePhases[0].name = "Intake";
  assert.throws(() => validateVocabulary(badShape), /vocabulary.schema.json/u);

  const phasesOnly = clone();
  delete phasesOnly.stages;
  assert.equal(validateVocabulary(phasesOnly), phasesOnly);

  const legacyStagesOnly = clone();
  delete legacyStagesOnly.lifecyclePhases;
  assert.equal(validateVocabulary(legacyStagesOnly), legacyStagesOnly);

  const mismatchedAlias = clone();
  mismatchedAlias.stages[0].purpose = "Drifted purpose.";
  assert.throws(
    () => validateVocabulary(mismatchedAlias),
    /lifecyclePhases and deprecated stages alias must match identically/u,
  );

  const duplicateFunction = clone();
  duplicateFunction.functions.pr.push({ name: "run-checks", purpose: "Run the checks again." });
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
    "naming-rules.mjs",
    "ci-status-needs.mjs",
    "origin-repository.mjs",
    "platform-boundary.mjs",
    "run-graph.mjs",
    "vocabulary-validation.mjs",
    "workflow-guardrails.mjs",
    "workflows-switch.mjs",
    "vocabulary.json",
  ]) {
    await writeFile(path.join(copy, name), await readFile(path.join(HERE, name)));
  }
  const installed = path.resolve(fileURLToPath(import.meta.resolve("yaml/package.json")), "../..");
  await symlink(installed, path.join(copy, "node_modules"), "dir");
  const result = await runAnalyzer(path.join(copy, "naming-lint.mjs"), ["--root", copy]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /vocabulary\.schema\.json/u);
});

test("the README lifecycle phase table lists the vocabulary's lifecycle phases in order", async () => {
  const readme = await readFile(path.join(HERE, "README.md"), "utf8");
  const table = readme
    .split("<!-- lifecycle-phases:begin -->")[1]
    ?.split("<!-- lifecycle-phases:end -->")[0];
  assert.ok(table, "README.md must carry the lifecycle-phases:begin/lifecycle-phases:end markers");
  const rows = [...table.matchAll(/^\| `([^`]+)` \| (.+) \|$/gmu)].map((match) => ({
    name: match[1],
    purpose: match[2],
  }));
  assert.deepEqual(rows, vocabulary.lifecyclePhases);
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
  const findings = await enforce(root);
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
      "check-links-online.yml": oneJobDoc("Check Links Online", "on: workflow_call\n", {
        jobId: "check-links",
        jobName: "Check Links",
        stepName: "Run check",
      }),
      "sync-standards.yml": oneJobDoc("Sync Standards", "on: workflow_call\n", {
        jobId: "sync-standards",
        jobName: "Sync Standards",
        stepName: "Run sync",
      }),
      "unknown-checks.yml": workflow("unknown-checks", ["check-links"]),
    },
  });
  const findings = await enforce(root);
  assert.deepEqual(summary(findings), [
    "error workflow-filename .github/workflows/unknown-checks.yml",
  ]);
});

test("private nested reusable workflows pass with Title Case or _Title Case and workflow_call only", async () => {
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
      "_run-scalar.yml": oneJobDoc("Run Scalar", "on: workflow_call\n"),
      "_pr-helper.yml": oneJobDoc("PR Helper", "on:\n  - workflow_call\n"),
      "_pr-language-checks.yml": oneJobDoc("_PR Language Checks", "on: workflow_call\n"),
      "_test-macos-gh.yml": oneJobDoc("_Test macOS GH", "on: workflow_call\n"),
      "_check-macos-gh.yml": oneJobDoc("Check macOS GH", "on: workflow_call\n"),
    },
  });
  assert.deepEqual(await enforce(root), []);
});

test("a job may carry the name of the private workflow that it calls", async () => {
  const findingsOf = async (id, uses) => {
    const root = await repository({
      workflows: {
        "pr-review.yml": `name: PR Review\non: pull_request\npermissions: {}\njobs:\n  ${id}:\n    name: CI\n    uses: ${uses}\n`,
      },
    });
    const findings = await enforce(root);
    return findings.filter(({ rule }) => rule.startsWith("job-id-")).length;
  };
  assert.equal(await findingsOf("ci", "./.github/workflows/_ci.yml"), 0);
  assert.equal(await findingsOf("ci", "$/.github/workflows/_ci.yml"), 0);
  const phase = "pr-language-checks";
  assert.equal(await findingsOf(phase, `./.github/workflows/_${phase}.yml`), 0);
  assert.equal(await findingsOf(phase, "./.github/workflows/_tests.yml"), 1);
  assert.equal(await findingsOf("ci", "./.github/workflows/_tests.yml"), 1);
  assert.equal(await findingsOf("ci", "other/repo/.github/workflows/_ci.yml@v1"), 1);
});

test("private workflows reject invalid filenames, names, and non-workflow_call triggers", async () => {
  const root = await repository({
    workflows: {
      "_.yml": oneJobDoc("", "on: workflow_call\n"),
      "__double.yml": oneJobDoc("Double", "on: workflow_call\n"),
      "_Execute-Agent.yml": oneJobDoc("Execute Agent", "on: workflow_call\n"),
      "_execute_agent.yml": oneJobDoc("Execute_agent", "on: workflow_call\n"),
      "_1-leg.yml": oneJobDoc("1 Leg", "on: workflow_call\n"),
      "_bad-name.yml": oneJobDoc("Wrong Name", "on: workflow_call\n"),
      "_double-prefix.yml": oneJobDoc("__Double Prefix", "on: workflow_call\n"),
      "_bad-case.yml": oneJobDoc("_bad case", "on: workflow_call\n"),
      "_missing-name.yml": oneJobDoc(undefined, "on: workflow_call\n"),
      "_trigger-scalar.yml": oneJobDoc("Trigger Scalar", "on: pull_request\n"),
      "_trigger-seq.yml": oneJobDoc(
        "Trigger Seq",
        "on:\n  - workflow_call\n  - workflow_dispatch\n",
      ),
      "_trigger-map.yml": oneJobDoc("Trigger Map", "on:\n  workflow_call: {}\n  push: {}\n"),
      "_trigger-missing.yml": oneJobDoc("Trigger Missing", ""),
      "_trigger-empty.yml": oneJobDoc("Trigger Empty", "on: []\n"),
      "_trigger-dup.yml": oneJobDoc("Trigger Dup", "on: workflow_call\non: workflow_dispatch\n"),
      "_trigger-merge.yml": oneJobDoc(
        "Trigger Merge",
        "x-triggers: &t\n  workflow_dispatch: {}\non:\n  <<: *t\n  workflow_call: {}\n",
      ),
      "_trigger-alias.yml": oneJobDoc(
        "Trigger Alias",
        "x-triggers: &t\n  workflow_call: {}\non: *t\n",
      ),
    },
  });
  const findings = await enforce(root);
  assert.deepEqual(summary(findings).sort(), [
    "error workflow-filename .github/workflows/_.yml",
    "error workflow-filename .github/workflows/_1-leg.yml",
    "error workflow-filename .github/workflows/_Execute-Agent.yml",
    "error workflow-filename .github/workflows/__double.yml",
    "error workflow-filename .github/workflows/_execute_agent.yml",
    "error workflow-name .github/workflows/_.yml",
    "error workflow-name .github/workflows/_bad-case.yml",
    "error workflow-name .github/workflows/_bad-name.yml",
    "error workflow-name .github/workflows/_double-prefix.yml",
    "error workflow-name .github/workflows/_missing-name.yml",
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
  assert.match(badName.message, /Title Case form of the file stem \(`_Bad Name` or `Bad Name`\)/u);
  const missingName = findings.find((item) => item.file === ".github/workflows/_missing-name.yml");
  assert.match(
    missingName.message,
    /has no `name:`; set it to the Title Case form of the file stem \(`_Missing Name` or `Missing Name`\)/u,
  );
  const triggerMap = findings.find((item) => item.file === ".github/workflows/_trigger-map.yml");
  assert.equal(triggerMap.line, 2);
  assert.match(triggerMap.message, /found `push`/u);
});

test("pr-require-checks enforces ci-status.needs completeness, duplicates, unknown ids, and aggregation", async () => {
  const makeGate = (needsBlock, stepBlock) => `name: PR Require Checks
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
    if: \${{ !cancelled() }}
    runs-on: ubuntu-24.04
${needsBlock}    steps:
${stepBlock}`;

  const lintGate = async (stepBlock, needsBlock = "    needs: [check-lint, check-test]\n") =>
    enforce(
      await repository({ workflows: { "pr-require-checks.yml": makeGate(needsBlock, stepBlock) } }),
    );

  const defaultStep = `      - name: Aggregate results\n        run: echo "\${{ join(needs.*.result, ' ') }}"\n`;

  assert.deepEqual(await lintGate(defaultStep), []);

  assert.deepEqual(
    await lintGate(
      `      - name: Check bare expression\n        if: contains(needs.*.result, 'failure')\n        run: "true"\n`,
      "    needs:\n      - check-lint\n      - check-test\n",
    ),
    [],
  );

  assert.deepEqual(
    await lintGate(
      `      - name: Inspect needs\n        env:\n          LANES: \${{ toJSON(needs) }}\n        run: echo "$LANES"\n`,
    ),
    [],
  );

  assert.deepEqual(
    await lintGate(
      `      - name: Report results\n        env:\n          RESULTS: \${{ needs.check-lint.result }} \${{ needs['check-test'].result }}\n        run: echo "$RESULTS"\n`,
    ),
    [],
  );

  const partialFindings = await lintGate(
    `      - name: Partial results\n        env:\n          RESULTS: \${{ needs.check-lint.result }}\n        run: echo "$RESULTS"\n`,
  );
  assert.deepEqual(
    partialFindings.map((item) => item.rule),
    ["gate-ci-status-aggregation"],
  );
  assert.match(partialFindings[0].message, /`check-test`/);

  assert.deepEqual(
    (
      await lintGate(
        `      - name: Fake literal\n        run: echo "\${{ 'toJSON(needs) needs.check-lint.result needs.check-test.result' }}"\n`,
      )
    ).map((item) => item.rule),
    ["gate-ci-status-aggregation"],
  );

  const findings = await lintGate(
    `      - name: Fake literal\n        run: echo "\${{ 'needs.*.result' }}"\n`,
    "    needs: [check-lint, check-lint, ghost-job]\n",
  );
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
    if: vars.WORKFLOWS_DISABLED != 'true'
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  check-advisory:
    name: Check Advisory
    if: vars.WORKFLOWS_DISABLED != 'true'
    runs-on: ubuntu-24.04
    steps:
      - name: Run advisory
        run: "true"
  ci-status:
    name: CI Status
    if: \${{ !cancelled() && vars.WORKFLOWS_DISABLED != 'true' }}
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
  assert.deepEqual(await enforce(root), []);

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
  const driftFindings = await enforce(root);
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

test("ci-workflows ad-hoc-agent.yml workflow-filename exemption applies only in ci-workflows", async () => {
  const root = await repository({
    workflows: {
      "ad-hoc-agent.yml": oneJobDoc("Ad Hoc Agent", "on:\n  workflow_call: {}\n", {
        jobId: "run-ad-hoc",
        jobName: "Run Ad Hoc",
        stepName: "Run check",
      }),
    },
  });
  assert.deepEqual(await enforce(root, { repository: "melodic-software/ci-workflows" }), []);
  const otherRepoFindings = await enforce(root, { repository: "melodic-software/standards" });
  assert.deepEqual(summary(otherRepoFindings), [
    "error workflow-filename .github/workflows/ad-hoc-agent.yml",
  ]);
});

test("the ad hoc agent must also stop manual runs, which other shared workflows let through", async () => {
  const switchAlone = "vars.WORKFLOWS_DISABLED != 'true'";
  const manualRunsPass = `(${switchAlone} || github.event_name == 'workflow_dispatch')`;
  const missingSwitch = async (file, name, condition) => {
    const source = oneJobDoc(name, "on: workflow_call\n").replace(
      "    runs-on:",
      () => `    if: ${condition}\n    runs-on:`,
    );
    const findings = await lintRepository({
      root: await repository({ workflows: { [file]: source } }),
      vocabulary: await loadVocabulary(),
      mode: "enforcing",
      repository: "melodic-software/ci-workflows",
    });
    return findings.filter(({ rule }) => rule === "workflows-switch-missing").length;
  };
  assert.equal(await missingSwitch("ad-hoc-agent.yml", "Ad Hoc Agent", manualRunsPass), 1);
  assert.equal(await missingSwitch("ad-hoc-agent.yml", "Ad Hoc Agent", switchAlone), 0);
  assert.equal(await missingSwitch("sync-standards.yml", "Sync Standards", manualRunsPass), 0);
});

await import("./local-clone-cases.mjs");
await import("./partition-naming-cases.mjs");
await import("./wave-0a-cases.mjs");
await import("./workflow-guardrails-cases.mjs");
