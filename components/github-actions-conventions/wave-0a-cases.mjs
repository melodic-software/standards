import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ConfigurationError,
  checkActivityName,
  checkStepName,
  lintRepository,
  loadVocabulary,
  parseSlotName,
  titleCaseName,
  validateVocabulary,
} from "./naming-lint.mjs";

const vocabulary = await loadVocabulary();
const tempDirs = [];

test.after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempRepo(files) {
  const root = await mkdtemp(path.join(tmpdir(), "naming-lint-wave0a-"));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relPath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);
  }
  return root;
}

const capabilityWorkflow = (
  stem,
  onBlock = "on: workflow_call",
) => `name: ${titleCaseName(stem, vocabulary.displayWords)}
${onBlock}
permissions: {}
jobs:
  ${stem === "review-pull-request" ? "gemini" : stem}:
    name: ${stem === "review-pull-request" ? "Gemini" : titleCaseName(stem, vocabulary.displayWords)}
    runs-on: ubuntu-24.04
    steps:
      - name: Run with Gemini engine
        run: "true"
`;

test("all registered public capabilities pass on workflow_call and disallow consumer triggers", async () => {
  const validFiles = {};
  for (const entry of vocabulary.capabilities) {
    validFiles[`.github/workflows/${entry.name}.yml`] = capabilityWorkflow(entry.name);
  }
  const cleanRoot = await makeTempRepo(validFiles);
  assert.deepEqual(await lintRepository({ root: cleanRoot, vocabulary, mode: "enforcing" }), []);

  const invalidRoot = await makeTempRepo({
    ".github/workflows/run-checks.yml": capabilityWorkflow("run-checks", "on: pull_request"),
    ".github/workflows/explore.yml": capabilityWorkflow(
      "explore",
      "on:\n  workflow_call: {}\n  workflow_dispatch: {}",
    ),
    ".github/workflows/unregistered-verb.yml": capabilityWorkflow("unregistered-verb").replace(
      "  unregistered-verb:\n    name: Unregistered Verb",
      "  build-widget:\n    name: Build Widget",
    ),
  });
  const findings = await lintRepository({ root: invalidRoot, vocabulary, mode: "enforcing" });
  assert.deepEqual(findings.map((item) => `${item.rule} ${item.file}`).sort(), [
    "workflow-filename .github/workflows/explore.yml",
    "workflow-filename .github/workflows/run-checks.yml",
    "workflow-filename .github/workflows/unregistered-verb.yml",
  ]);
});

test("validateVocabulary rejects stage-prefixed, trigger-prefixed, or non-verb capabilities and unallowed cross-repo exemptions", () => {
  for (const badName of ["intake-triage", "pr-run-checks", "on-pull-request", "notaverb-thing"]) {
    const cloned = structuredClone(vocabulary);
    cloned.capabilities.push({ name: badName, status: "reserved" });
    assert.throws(() => validateVocabulary(cloned), ConfigurationError, badName);
  }

  const missingTargets = structuredClone(vocabulary);
  missingTargets.exemptions.push({
    path: ".github/workflows/on-issue-ready.yml",
    rules: ["workflow-private-cross-repo-call"],
    reason: "Missing allowedTargets test.",
  });
  assert.throws(() => validateVocabulary(missingTargets), ConfigurationError);

  for (const wildcardPath of [
    ".github/workflows/_secret.yml",
    ".github/workflows*",
    ".github/w*",
    ".github/*",
  ]) {
    const wildcardWorkflow = structuredClone(vocabulary);
    wildcardWorkflow.exemptions.push({
      path: wildcardPath,
      rules: ["*"],
      reason: "Wildcard cannot waive workflow rules.",
    });
    assert.throws(() => validateVocabulary(wildcardWorkflow), ConfigurationError, wildcardPath);
  }
});

test("consumer on-* workflows allow event triggers and forbid missing/empty on:, workflow_call-only, or factory prefixes", async () => {
  const root = await makeTempRepo({
    ".github/workflows/on-pull-request.yml": `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    ".github/workflows/on-empty.yml": `name: On Empty
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    ".github/workflows/on-empty-map.yml": `name: On Empty Map
on: {}
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    ".github/workflows/on-issue-labeled.yml": `name: On Issue Labeled
on: workflow_call
permissions: {}
jobs:
  triage-work-item:
    name: Triage Work Item
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    ".github/workflows/on-factory.yml": `name: On Factory
on: issues
permissions: {}
jobs:
  triage-work-item:
    name: Triage Work Item
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(findings.map((item) => `${item.rule} ${item.file}`).sort(), [
    "workflow-filename .github/workflows/on-empty-map.yml",
    "workflow-filename .github/workflows/on-empty.yml",
    "workflow-filename .github/workflows/on-factory.yml",
    "workflow-filename .github/workflows/on-issue-labeled.yml",
  ]);
});

test("workflow-private-cross-repo-call blocks cross-repo _* workflows except scoped exemptions and never honors wildcard *", async () => {
  const caller = (name, uses) => `name: ${name}
on: pull_request
permissions: {}
jobs:
  verify-trigger:
    name: Verify Trigger
    uses: ${uses}
`;
  const deniedRoot = await makeTempRepo({
    ".github/workflows/on-pull-request.yml": caller(
      "On Pull Request",
      "melodic-software/ci-workflows/.github/workflows/_execute-agent.yml@main",
    ),
    ".github/workflows/on-issue-ready.yml": caller(
      "On Issue Ready",
      "melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml@main",
    ),
    ".github/workflows/pr-require-checks.yml": `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  run-local:
    name: Run Local
    uses: ./.github/workflows/_local-helper.yml
  run-root-ref:
    name: Run Root Ref
    uses: $/.github/workflows/_other-helper.yml
  ci-status:
    name: CI Status
    if: \${{ !cancelled() }}
    runs-on: ubuntu-24.04
    needs: [run-local, run-root-ref]
    steps:
      - name: Aggregate
        run: echo "\${{ join(needs.*.result, ' ') }}"
`,
  });
  const denied = await lintRepository({
    root: deniedRoot,
    repository: "melodic-software/standards",
    vocabulary,
    mode: "enforcing",
  });
  assert.deepEqual(denied.map((item) => `${item.rule} ${item.file}`).sort(), [
    "workflow-private-cross-repo-call .github/workflows/on-issue-ready.yml",
    "workflow-private-cross-repo-call .github/workflows/on-pull-request.yml",
  ]);

  const bridgeRoot = await makeTempRepo({
    ".github/workflows/on-issue-ready.yml": `name: On Issue Ready
on: issues
permissions: {}
jobs:
  verify-trigger:
    name: Verify Trigger
    uses: melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml@main
  run-agent:
    name: Run Agent
    uses: melodic-software/ci-workflows/.github/workflows/_execute-agent.yml@main
`,
  });
  const bridgeFindings = await lintRepository({
    root: bridgeRoot,
    repository: "melodic-software/standards",
    vocabulary: {
      ...vocabulary,
      exemptions: [
        ...vocabulary.exemptions,
        {
          path: ".github/workflows/on-issue-ready.yml",
          repository: "melodic-software/standards",
          rules: ["workflow-private-cross-repo-call"],
          allowedTargets: [
            "melodic-software/ci-workflows/.github/workflows/_partitioned-agent-stage.yml",
          ],
          reason: "Test scoped allowedTargets enforcement.",
        },
      ],
    },
    mode: "enforcing",
  });
  assert.deepEqual(
    bridgeFindings.map((item) => `${item.rule} ${item.line}`),
    ["workflow-private-cross-repo-call 10"],
  );

  const wildcardBypassRoot = await makeTempRepo({
    ".github/workflows/_secret-helper.yml": `name: Secret Helper
on: pull_request
permissions: {}
jobs:
  run-cross:
    name: Run Cross
    uses: melodic-software/ci-workflows/.github/workflows/_execute-agent.yml@main
`,
  });
  const unwaived = await lintRepository({
    root: wildcardBypassRoot,
    repository: "melodic-software/standards",
    vocabulary: {
      ...vocabulary,
      exemptions: [
        {
          path: ".github/workflows/_secret-helper.yml",
          repository: "melodic-software/standards",
          rules: ["*"],
          reason: "Test that wildcard cannot bypass private trigger or cross-repo private calls.",
        },
      ],
    },
    mode: "enforcing",
  });
  assert.deepEqual(unwaived.map((item) => item.rule).sort(), [
    "workflow-private-cross-repo-call",
    "workflow-private-trigger",
  ]);
});

test("yaml-platform-boundary scans whole repo, accepts zizmor.yaml and legacy/synced component .yml, blocks zizmor.yml and new non-platform .yml, and separates action helpers", async () => {
  const validRoot = await makeTempRepo({
    ".github/dependabot.yml": "version: 2\n",
    ".github/zizmor.yaml": "rules: {}\n",
    ".github/actionlint.yaml": "self-hosted-runner: {}\n",
    ".github/ISSUE_TEMPLATE/bug.yml": "name: Bug\n",
    ".github/actions/run-checks/action.yml": `name: Run Checks
runs:
  using: composite
  steps:
    - name: Run checks
      run: "true"
      shell: bash
`,
    ".github/actions/run-checks/config.yaml": "mode: enforcing\n",
    "config/policy.yaml": "key: value\n",
    "config/ecosystems/node.yaml": "enabled: true\n",
    "docs/conventions/policy.yaml": "key: value\n",
    "docs/conventions/source-control/commit-convention.yml": "legacy: true\n",
    ".github/standards/go-analysis/golangci-complexity.yml": "linters: {}\n",
    "distribution/sync-manifest.yml": `version: 2
components:
  managed-files-guard-caller:
    files:
      components/managed-files-guard/managed-files-guard.yml: .github/workflows/pr-check-managed-files-hosted.yml
`,
    "components/managed-files-guard/managed-files-guard.yml":
      "name: PR Check Managed Files Hosted\n",
    "components/ast-grep/sgconfig.yaml": "ruleDirs: [rules]\n",
    "components/commit-convention/commit-convention.yml": "legacy: true\n",
    "components/lefthook-base/lefthook.yml": "pre-commit: {}\n",
    "components/lychee-online/targets/example.yml": "name: Example\n",
  });
  assert.deepEqual(await lintRepository({ root: validRoot, vocabulary, mode: "enforcing" }), []);

  const badRoot = await makeTempRepo({
    ".github/dependabot.yaml": "version: 2\n",
    ".github/zizmor.yml": "rules: {}\n",
    ".github/actionlint.yml": "self-hosted-runner: {}\n",
    ".github/ISSUE_TEMPLATE/bug.yaml": "name: Bug\n",
    ".github/actions/run-checks/action.yaml": `name: Run Checks
runs:
  using: composite
  steps:
    - name: Run checks
      run: "true"
      shell: bash
`,
    ".github/actions/check-other/action.yml": `name: Check Other
runs:
  using: composite
  steps:
    - name: Check other
      run: "true"
      shell: bash
`,
    ".github/actions/check-other/helper.yml": "helper: true\n",
    ".github/workflows/on-pull-request.yaml": `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    "config/policy.yml": "key: value\n",
    "docs/conventions/policy.yml": "key: value\n",
    "components/new-tool/config.yml": "enabled: true\n",
    "components/ast-grep/sgconfig.yml": "ruleDirs: [rules]\n",
    "tools/custom.yml": "enabled: true\n",
  });
  const findings = await lintRepository({ root: badRoot, vocabulary, mode: "enforcing" });
  assert.deepEqual(findings.map((item) => `${item.rule} ${item.file}`).sort(), [
    "yaml-platform-boundary .github/ISSUE_TEMPLATE/bug.yaml",
    "yaml-platform-boundary .github/actionlint.yml",
    "yaml-platform-boundary .github/actions/check-other/helper.yml",
    "yaml-platform-boundary .github/actions/run-checks/action.yaml",
    "yaml-platform-boundary .github/dependabot.yaml",
    "yaml-platform-boundary .github/workflows/on-pull-request.yaml",
    "yaml-platform-boundary .github/zizmor.yml",
    "yaml-platform-boundary components/ast-grep/sgconfig.yml",
    "yaml-platform-boundary components/new-tool/config.yml",
    "yaml-platform-boundary config/policy.yml",
    "yaml-platform-boundary docs/conventions/policy.yml",
    "yaml-platform-boundary tools/custom.yml",
  ]);
});

test("config/ paths pass vocabulary exemption schema and platform-boundary context checks", async () => {
  for (const exemptionPath of [
    "config/source-control/commit-convention.yml",
    "config/ecosystems/*",
  ]) {
    const validVocab = structuredClone(vocabulary);
    validVocab.exemptions.push({
      path: exemptionPath,
      rules: ["yaml-platform-boundary"],
      reason: "Transition exemption under config/.",
    });
    assert.equal(validateVocabulary(validVocab), validVocab);
  }

  const invalidVocab = structuredClone(vocabulary);
  invalidVocab.exemptions.push({
    path: "src/config.yml",
    rules: ["yaml-platform-boundary"],
    reason: "Unauthorized prefix must fail schema validation.",
  });
  assert.throws(() => validateVocabulary(invalidVocab), ConfigurationError);

  const exemptedRoot = await makeTempRepo({
    "config/policy.yaml": "key: value\n",
    "config/source-control/commit-convention.yml": "legacy: true\n",
  });
  const configVocab = structuredClone(vocabulary);
  configVocab.exemptions.push({
    path: "config/source-control/commit-convention.yml",
    rules: ["yaml-platform-boundary"],
    reason: "Transition exemption under config/.",
  });
  assert.deepEqual(
    await lintRepository({ root: exemptedRoot, vocabulary: configVocab, mode: "enforcing" }),
    [],
  );

  const mixedRoot = await makeTempRepo({
    "config/policy.yaml": "key: value\n",
    "config/nested/legacy.yml": "legacy: true\n",
  });
  const mixedFindings = await lintRepository({ root: mixedRoot, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    mixedFindings.map(({ rule, file, message }) => ({ rule, file, message })),
    [
      {
        rule: "yaml-platform-boundary",
        file: "config/nested/legacy.yml",
        message:
          "non-platform YAML file `config/nested/legacy.yml` must use `.yaml` (RFC 9512 clean platform boundary)",
      },
    ],
  );
});

test("yaml-platform-boundary names the platform directory whose nested files mix extensions", async () => {
  const root = await makeTempRepo({
    ".github/ISSUE_TEMPLATE/bug.yml": "name: Bug\n",
    ".github/ISSUE_TEMPLATE/nested/extra.yaml": "key: value\n",
    ".github/workflows/nested/helper.yaml": "key: value\n",
    ".github/workflows/on-pull-request.yml": `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
    ".github/actions/run-checks/nested/config.yaml": "key: value\n",
    "docs/conventions/policy.yaml": "key: value\n",
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings.map(({ rule, file, line, message }) => ({ rule, file, line, message })),
    [
      {
        rule: "yaml-platform-boundary",
        file: ".github/ISSUE_TEMPLATE/nested/extra.yaml",
        line: 1,
        message: "context `.github/ISSUE_TEMPLATE` mixes `.yml` and `.yaml` extensions",
      },
      {
        rule: "yaml-platform-boundary",
        file: ".github/workflows/nested/helper.yaml",
        line: 1,
        message: "context `.github/workflows` mixes `.yml` and `.yaml` extensions",
      },
    ],
  );
});

test("yaml-platform-boundary keeps a valid workflow clean when a nested .yml sorts before it", async () => {
  const workflow = `name: On Pull Request
on: pull_request
permissions: {}
jobs:
  run-checks:
    name: Run Checks
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`;
  const root = await makeTempRepo({
    ".github/workflows/a-nested/helper.yml": "key: value\n",
    ".github/workflows/on-merge-group.yaml": workflow.replace("On Pull Request", "On Merge Group"),
    ".github/workflows/on-pull-request.yml": workflow,
    "action-platform-root/config.yaml": "key: value\n",
    "action.yml": `name: Root Action
runs:
  using: composite
  steps:
    - name: Run it
      run: "true"
      shell: bash
`,
  });
  const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
  assert.deepEqual(
    findings
      .filter((item) => item.rule === "yaml-platform-boundary")
      .map((item) => item.file)
      .sort(),
    [".github/workflows/a-nested/helper.yml", ".github/workflows/on-merge-group.yaml"],
  );
});

test("vocabulary.json scrubs legacy dossier and post-merge sweep phrasing on capabilities", () => {
  const byName = new Map(vocabulary.capabilities.map((entry) => [entry.name, entry]));
  for (const name of ["explore", "research", "tidy-code", "run-mutation-tests"]) {
    const purpose = byName.get(name)?.purpose ?? "";
    assert.doesNotMatch(purpose, /\bdossier\b|post-merge|sweeps/iu, `${name} purpose: ${purpose}`);
  }
});

test("gemini engine, Gemini proper noun, and removed maintenance exemptions behave as specified", async () => {
  assert.equal(checkActivityName("gemini", vocabulary), undefined);
  assert.equal(checkStepName("Run Gemini agent", vocabulary), undefined);

  const unexemptedRoot = await makeTempRepo({
    ".github/workflows/maintenance-tidy-code-legacy.yml": `name: Maintenance Tidy Code Legacy
on: schedule
permissions: {}
jobs:
  tidy-code:
    name: Tidy Code
    runs-on: ubuntu-24.04
    steps:
      - name: Run it
        run: "true"
`,
  });
  for (const repository of ["melodic-software/standards", "melodic-software/claude-code-plugins"]) {
    assert.deepEqual(
      (
        await lintRepository({
          root: unexemptedRoot,
          repository,
          vocabulary,
          mode: "enforcing",
        })
      ).map((item) => item.rule),
      ["workflow-filename"],
    );
  }
});

test("pr-require-checks enforces ci-status if condition includes always() or !cancelled()", async () => {
  const makeGateWithIf = (ifBlock) => `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  check-lint:
    name: Check Lint
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  ci-status:
    name: CI Status
${ifBlock}    runs-on: ubuntu-24.04
    needs: [check-lint]
    steps:
      - name: Aggregate results
        run: echo "\${{ join(needs.*.result, ' ') }}"
`;

  const validConditions = [
    "    if: always()\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ always() }}\n",
    "    if: '!cancelled()'\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !cancelled() }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !cancelled() && github.event_name == 'pull_request' }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ always() && github.event_name == 'pull_request' }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !(cancelled()) }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !(!always()) }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ (always()) }}\n",
  ];
  for (const ifBlock of validConditions) {
    const root = await makeTempRepo({
      ".github/workflows/pr-require-checks.yml": makeGateWithIf(ifBlock),
    });
    assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), [], ifBlock);
  }

  const invalidConditions = [
    "",
    "    if: github.event_name == 'pull_request'\n",
    "    if: success()\n",
    "    if: cancelled()\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ 'always()' }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !always() }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !!cancelled() }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !(always()) }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !((always())) }}\n",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub expression, not a JS template
    "    if: ${{ !(!(cancelled())) }}\n",
  ];
  for (const ifBlock of invalidConditions) {
    const root = await makeTempRepo({
      ".github/workflows/pr-require-checks.yml": makeGateWithIf(ifBlock),
    });
    const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
    assert.deepEqual(
      findings.map((item) => item.rule),
      ["gate-ci-status-if"],
      ifBlock || "<missing if>",
    );
  }
});

test("ci-status aggregation reads references around quoted literals and inside parallel steps", async () => {
  const makeGate = (needs, steps) => `name: PR Require Checks
on: pull_request
permissions: {}
jobs:
  check-lint:
    name: Check Lint
    runs-on: ubuntu-24.04
    steps:
      - name: Run lint
        run: "true"
  ci-status:
    name: CI Status
    if: always()
    runs-on: ubuntu-24.04
${needs}    steps:
${steps}`;
  const rules = async (needs, steps) => {
    const root = await makeTempRepo({
      ".github/workflows/pr-require-checks.yml": makeGate(needs, steps),
    });
    const findings = await lintRepository({ root, vocabulary, mode: "enforcing" });
    return findings.map((item) => item.rule);
  };
  const needs = "    needs: check-lint\n";
  const step = (expression) =>
    `      - name: Report results\n        run: echo "\${{ ${expression} }}"\n`;

  assert.deepEqual(await rules(needs, step("format('it''s {0}', needs['check-lint'].result)")), []);
  assert.deepEqual(
    await rules(
      needs,
      `      - parallel:\n          - name: Report results\n            run: echo "\${{ needs['check-lint'].result }}"\n`,
    ),
    [],
  );
  assert.deepEqual(await rules(needs, step("'it''s needs.check-lint.result'")), [
    "gate-ci-status-aggregation",
  ]);
  assert.deepEqual(await rules("    needs: {}\n", step("toJSON(needs)")), [
    "gate-ci-status-needs-invalid",
  ]);
});

test("maintenance vocabulary accepts discover-gh-extensions, run-mutation-dotnet, and sync-config-resolver", async () => {
  for (const fn of ["discover-gh-extensions", "run-mutation-dotnet", "sync-config-resolver"]) {
    assert.deepEqual(parseSlotName(`maintenance-${fn}`, vocabulary), {
      stage: "maintenance",
      function: fn,
      modifier: undefined,
    });
  }
  const maintenanceDoc = (name, jobId, jobName) => `name: ${name}
on:
  schedule:
    - cron: "17 7 * * *"
  workflow_dispatch:
permissions: {}
jobs:
  ${jobId}:
    name: ${jobName}
    runs-on: ubuntu-24.04
    steps:
      - name: Run maintenance check
        run: "true"
`;
  const root = await makeTempRepo({
    ".github/workflows/maintenance-discover-gh-extensions.yml": maintenanceDoc(
      "Maintenance Discover GH Extensions",
      "discover",
      "Discover",
    ),
    ".github/workflows/maintenance-run-mutation-dotnet.yml": maintenanceDoc(
      "Maintenance Run Mutation .NET",
      "run-mutation-dotnet",
      "Run Mutation .NET",
    ),
    ".github/workflows/maintenance-sync-config-resolver.yml": maintenanceDoc(
      "Maintenance Sync Config Resolver",
      "sync",
      "Sync Config Resolver",
    ),
  });
  assert.deepEqual(await lintRepository({ root, vocabulary, mode: "enforcing" }), []);
});
