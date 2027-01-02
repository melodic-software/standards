import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AGENT_ROLE_EXPRESSION,
  CHOSEN_ROLE_EXPRESSIONS,
  checkRunnerRoles,
  DEFAULT_RUNNER_ROLES_PATH,
  loadRunnerRolesCatalog,
  STAGE_FLAGS_AGENT_ROLE_EXPRESSION,
} from "./check-runner-roles.mjs";

const expr = (body) => `\${{ ${body} }}`;

function withTempWorkflows(workflows, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "check-runner-roles-"));
  try {
    const workflowsDir = path.join(dir, ".github", "workflows");
    mkdirSync(workflowsDir, { recursive: true });
    for (const [name, content] of Object.entries(workflows)) {
      writeFileSync(path.join(workflowsDir, name), content, "utf8");
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VALID_PRIVATE_VARS = {
  RUNNER_ROLE_LIGHT: "ubuntu-slim",
  RUNNER_ROLE_BUILD: "ubuntu-24.04-arm",
  RUNNER_ROLE_AGENT: "ubuntu-24.04-arm",
  RUNNER_ROLE_SELF_HOSTED_AGENT: "self-hosted-agent",
  RUNNER_ROLE_HOSTED_LIGHT: "ubuntu-slim",
  RUNNER_ROLE_HOSTED_BUILD: "ubuntu-24.04",
};

test("loadRunnerRolesCatalog reads runner-roles.json from its own component directory by default", () => {
  const catalog = loadRunnerRolesCatalog();
  assert.equal(catalog.source, DEFAULT_RUNNER_ROLES_PATH);
  assert.ok(catalog.roles.has("LIGHT"));
  assert.ok(catalog.roles.has("BUILD"));
  assert.ok(catalog.roles.has("AGENT"));
  assert.ok(catalog.roles.has("SELF_HOSTED_AGENT"));
  assert.ok(catalog.roles.has("HOSTED_LIGHT"));
  assert.ok(catalog.roles.has("HOSTED_BUILD"));
  assert.ok(catalog.modelSecrets.has("ANTHROPIC_API_KEY"));
});

test("checkRunnerRoles accepts valid roles, fallbacks, model secrets on AGENT, and public platform matrices", () => {
  withTempWorkflows(
    {
      "ci.yml": [
        "name: CI",
        "on: push",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  light:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim'")}`,
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo ok",
        "  build:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_BUILD || 'ubuntu-24.04'")}`,
        "    container: node:24",
        "    timeout-minutes: 30",
        "    steps:",
        "      - run: echo ok",
        "  agent:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_AGENT || 'ubuntu-24.04'")}`,
        "    environment: agent-sandbox",
        "    env:",
        `      KEY: ${expr("secrets.ANTHROPIC_API_KEY")}`,
        "    steps:",
        "      - run: echo ok",
        "  self-hosted-agent:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    env:",
        `      KEY: ${expr("secrets.GEMINI_API_KEY")}`,
        "    steps:",
        "      - run: echo ok",
        "  self-hosted-agent-local-session:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
        "  deploy:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_HOSTED_LIGHT || 'ubuntu-slim'")}`,
        "    timeout-minutes: 10",
        "    permissions:",
        "      contents: write",
        "    environment: prod",
        "    env:",
        `      KEY: ${expr("secrets.APP_PRIVATE_KEY")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
    },
    (root) => {
      const result = checkRunnerRoles({ root, isPublic: false, variables: VALID_PRIVATE_VARS });
      assert.deepEqual(result.findings, []);
      assert.equal(result.checkedWorkflows, 1);
    },
  );

  withTempWorkflows(
    {
      "platforms.yml": [
        "name: Platforms",
        "on: pull_request",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  matrix:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-24.04, windows-2025, macos-26]",
        `    runs-on: ${expr("matrix.os")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
    },
    (root) => {
      assert.deepEqual(checkRunnerRoles({ root, isPublic: true }).findings, []);
      assert.equal(
        checkRunnerRoles({ root, isPublic: false, checkVariables: false }).findings.length,
        1,
      );
    },
  );
});

test("checkRunnerRoles flags bad roles, fallbacks, secrets, permissions, environments, containers, timeouts, and retired inputs", () => {
  withTempWorkflows(
    {
      "bad.yml": [
        "name: Bad",
        "on: push",
        "jobs:",
        "  hardcoded:",
        "    runs-on: ubuntu-24.04",
        "    steps:",
        "      - run: echo no role",
        "  unknown-role:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_UNKNOWN || 'ubuntu-slim'")}`,
        "    steps:",
        "      - run: echo bad",
        "  bad-fallback:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_BUILD || 'ubuntu-slim'")}`,
        "    permissions:",
        "      contents: read",
        "    steps:",
        "      - run: echo bad",
        "  light-timeout-and-container:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim'")}`,
        "    permissions:",
        "      contents: write",
        "    environment: prod",
        "    container: alpine:3.21",
        "    timeout-minutes: 20",
        "    env:",
        `      TOKEN: ${expr("secrets.NPM_TOKEN")}`,
        "    steps:",
        "      - run: echo bad",
        "  agent-control-secret:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_AGENT || 'ubuntu-24.04'")}`,
        "    permissions:",
        "      contents: read",
        "    env:",
        `      KEY: ${expr("secrets.APP_PRIVATE_KEY")}`,
        "    steps:",
        "      - run: echo bad",
        "  self-hosted-agent-control-secret:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    permissions:",
        "      contents: read",
        "    env:",
        `      KEY: ${expr("secrets.APP_PRIVATE_KEY")}`,
        "    steps:",
        "      - run: echo bad",
        "  self-hosted-agent-bad-fallback:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'ubuntu-24.04'")}`,
        "    permissions:",
        "      contents: read",
        "    steps:",
        "      - run: echo bad",
        "  caller:",
        "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
        "    with:",
        "      runner-role: NONEXISTENT",
        "      runner: ubuntu-24.04",
      ].join("\n"),
    },
    (root) => {
      const { findings } = checkRunnerRoles({ root, isPublic: false, checkVariables: false });
      const messages = findings.map((item) => item.message);
      assert.ok(
        messages.some((m) => m.includes("hardcoded") && m.includes("names no runner role")),
      );
      assert.ok(
        messages.some((m) => m.includes("unknown-role") && m.includes("unknown runner role")),
      );
      assert.ok(
        messages.some(
          (m) => m.includes("bad-fallback") && m.includes("falls back to 'ubuntu-slim'"),
        ),
      );
      assert.ok(
        messages.some(
          (m) =>
            m.includes("light-timeout-and-container") &&
            m.includes("contents: write") &&
            m.includes("a deployment environment") &&
            m.includes("secret NPM_TOKEN"),
        ),
      );
      assert.ok(
        messages.some(
          (m) =>
            m.includes("light-timeout-and-container") && m.includes("runs a container on LIGHT"),
        ),
      );
      assert.ok(
        messages.some(
          (m) =>
            m.includes("light-timeout-and-container") &&
            m.includes("timeout-minutes of 15 or less"),
        ),
      );
      assert.ok(
        messages.some(
          (m) => m.includes("agent-control-secret") && m.includes("secret APP_PRIVATE_KEY"),
        ),
      );
      assert.ok(
        messages.some(
          (m) =>
            m.includes("self-hosted-agent-control-secret") && m.includes("secret APP_PRIVATE_KEY"),
        ),
      );
      assert.ok(
        messages.some(
          (m) =>
            m.includes("self-hosted-agent-bad-fallback") &&
            m.includes("falls back to 'ubuntu-24.04'") &&
            m.includes("SELF_HOSTED_AGENT falls back to 'self-hosted-agent'"),
        ),
      );
      assert.ok(
        messages.some(
          (m) => m.includes("caller") && m.includes("unknown runner role 'NONEXISTENT'"),
        ),
      );
      assert.ok(messages.some((m) => m.includes("caller") && m.includes("passes 'runner'")));
    },
  );
});

test("checkRunnerRoles enforces strict LIGHT fallback and private variable validation", () => {
  withTempWorkflows(
    {
      "light-transitional.yml": [
        "name: Light",
        "on: push",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  check:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_LIGHT || 'ubuntu-24.04'")}`,
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
    },
    (root) => {
      assert.deepEqual(
        checkRunnerRoles({ root, isPublic: false, checkVariables: false, strict: false }).findings,
        [],
      );
      const strictFindings = checkRunnerRoles({
        root,
        isPublic: false,
        checkVariables: false,
        strict: true,
      }).findings;
      assert.equal(strictFindings.length, 1);
      assert.match(strictFindings[0].message, /falls back to 'ubuntu-24\.04'/u);

      const varFindings = checkRunnerRoles({
        root,
        isPublic: false,
        checkVariables: true,
        variables: {
          ...VALID_PRIVATE_VARS,
          RUNNER_ROLE_HOSTED_LIGHT: "ubicloud-standard-2",
          RUNNER_ROLE_SELF_HOSTED_AGENT: "ubicloud-standard-2",
          RUNNER_ROLE_BUILD: "",
        },
      }).findings;
      assert.ok(varFindings.some((f) => f.message.includes("RUNNER_ROLE_BUILD is missing")));
      assert.ok(
        varFindings.some((f) =>
          f.message.includes("RUNNER_ROLE_HOSTED_LIGHT holds 'ubicloud-standard-2'"),
        ),
      );
      assert.ok(
        varFindings.some((f) =>
          f.message.includes(
            "RUNNER_ROLE_SELF_HOSTED_AGENT holds 'ubicloud-standard-2', which drifts from 'self-hosted-agent'",
          ),
        ),
      );

      const withoutSelfHostedVar = { ...VALID_PRIVATE_VARS };
      delete withoutSelfHostedVar.RUNNER_ROLE_SELF_HOSTED_AGENT;
      assert.deepEqual(
        checkRunnerRoles({
          root,
          isPublic: false,
          checkVariables: true,
          variables: withoutSelfHostedVar,
        }).findings,
        [],
      );
    },
  );
});

test("checkRunnerRoles allows reusable workflows to forward inputs.runner-role to internal helper workflows only", () => {
  const forwarded = [
    "name: Checks",
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      runner-role:",
    "        type: string",
    "        default: LIGHT",
    "jobs:",
    "  helper:",
    "    uses: $/.github/workflows/_helper.yml",
    "    with:",
    `      runner-role: ${expr("inputs.runner-role")}`,
  ].join("\n");

  withTempWorkflows({ "run-checks.yml": forwarded }, (root) => {
    assert.deepEqual(
      checkRunnerRoles({ root, isPublic: false, variables: VALID_PRIVATE_VARS }).findings,
      [],
    );
  });

  withTempWorkflows(
    { "run-checks.yml": forwarded.replace("_helper.yml", "public-helper.yml") },
    (root) => {
      const { findings } = checkRunnerRoles({
        root,
        isPublic: false,
        variables: VALID_PRIVATE_VARS,
      });
      assert.equal(findings.length, 1);
      assert.match(
        findings[0].message,
        /passes unknown runner role '\$\{\{ inputs\.runner-role \}\}'/u,
      );
    },
  );

  withTempWorkflows(
    {
      "run-checks.yml": forwarded.replace(
        "workflow_call:\n    inputs:\n      runner-role:\n        type: string\n        default: LIGHT",
        "pull_request:",
      ),
    },
    (root) => {
      const { findings } = checkRunnerRoles({
        root,
        isPublic: false,
        variables: VALID_PRIVATE_VARS,
      });
      assert.equal(findings.length, 1);
      assert.match(
        findings[0].message,
        /passes unknown runner role '\$\{\{ inputs\.runner-role \}\}'/u,
      );
    },
  );
});

test("checkRunnerRoles permits public ARM64 fallback expressions for caller-chosen roles while rejecting static fallbacks", () => {
  for (const chosenExpression of CHOSEN_ROLE_EXPRESSIONS) {
    withTempWorkflows(
      {
        "run-checks.yml": [
          "name: Run Checks",
          "on: workflow_call",
          "permissions:",
          "  contents: read",
          "jobs:",
          "  checks:",
          `    runs-on: ${chosenExpression}`,
          "    timeout-minutes: 15",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
      (root) => {
        assert.deepEqual(
          checkRunnerRoles({ root, isPublic: true }).findings,
          [],
          `expected public workflow to accept ${chosenExpression}`,
        );
        assert.deepEqual(
          checkRunnerRoles({ root, isPublic: false, variables: VALID_PRIVATE_VARS }).findings,
          [],
          `expected private workflow to accept ${chosenExpression}`,
        );
      },
    );
  }

  withTempWorkflows(
    {
      "bad-chosen.yml": [
        "name: Bad Chosen",
        "on: workflow_call",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  static-arm:",
        `    runs-on: ${expr("vars[format('RUNNER_ROLE_{0}', inputs.runner-role)] || 'ubuntu-24.04-arm'")}`,
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo bad",
        "  over-timeout:",
        `    runs-on: ${[...CHOSEN_ROLE_EXPRESSIONS][1]}`,
        "    timeout-minutes: 20",
        "    steps:",
        "      - run: echo bad",
      ].join("\n"),
    },
    (root) => {
      const messages = checkRunnerRoles({ root, isPublic: true }).findings.map(
        (finding) => finding.message,
      );
      assert.ok(
        messages.some(
          (m) => m.includes("static-arm") && m.includes("falls back to 'ubuntu-24.04-arm'"),
        ),
      );
      assert.ok(
        messages.some(
          (m) => m.includes("over-timeout") && m.includes("timeout-minutes of 15 or less"),
        ),
      );
    },
  );
});

test("checkRunnerRoles permits closed AGENT/SELF_HOSTED_AGENT role selection only in workflow_call workflows and enforces visibility and drift guards", () => {
  const validAgentHelper = [
    "name: Execute Agent",
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      runner-role:",
    "        type: string",
    '        default: ""',
    "permissions:",
    "  contents: read",
    "jobs:",
    "  run-agent:",
    `    runs-on: ${AGENT_ROLE_EXPRESSION}`,
    "    environment: agent-sandbox",
    "    timeout-minutes: 90",
    "    env:",
    `      KEY: ${expr("secrets.GEMINI_API_KEY")}`,
    "    steps:",
    "      - run: echo ok",
  ].join("\n");

  const validStageCaller = [
    "name: Partitioned Stage",
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      runner-role:",
    "        type: string",
    '        default: ""',
    "      stage-flags:",
    "        type: string",
    '        default: ""',
    "permissions:",
    "  contents: read",
    "jobs:",
    "  primary:",
    "    uses: $/.github/workflows/_execute-agent.yml",
    "    with:",
    `      runner-role: ${STAGE_FLAGS_AGENT_ROLE_EXPRESSION}`,
    "  fallback:",
    "    uses: $/.github/workflows/_execute-agent.yml",
    "    with:",
    `      runner-role: ${expr("needs.plan.outputs.fallback-runner-role || 'AGENT'")}`,
    "  explicit-fallback:",
    "    uses: $/.github/workflows/_execute-agent.yml",
    "    with:",
    `      runner-role: ${expr("inputs.runner-role || 'SELF_HOSTED_AGENT'")}`,
  ].join("\n");

  withTempWorkflows(
    { "_execute-agent.yml": validAgentHelper, "_partitioned-stage.yml": validStageCaller },
    (root) => {
      assert.deepEqual(
        checkRunnerRoles({ root, isPublic: false, variables: VALID_PRIVATE_VARS }).findings,
        [],
      );
      assert.deepEqual(checkRunnerRoles({ root, isPublic: true }).findings, []);

      const withoutSelfHostedVar = { ...VALID_PRIVATE_VARS };
      delete withoutSelfHostedVar.RUNNER_ROLE_SELF_HOSTED_AGENT;
      const missingVarFindings = checkRunnerRoles({
        root,
        isPublic: false,
        variables: withoutSelfHostedVar,
      }).findings;
      assert.ok(
        missingVarFindings.some((f) =>
          f.message.includes("RUNNER_ROLE_SELF_HOSTED_AGENT is missing"),
        ),
      );
    },
  );

  withTempWorkflows(
    {
      "_execute-agent.yml": validAgentHelper
        .replace("secrets.GEMINI_API_KEY", "secrets.APP_PRIVATE_KEY")
        .replace("contents: read", "contents: write"),
    },
    (root) => {
      const messages = checkRunnerRoles({
        root,
        isPublic: false,
        variables: VALID_PRIVATE_VARS,
      }).findings.map((finding) => finding.message);
      assert.equal(messages.length, 1);
      assert.match(messages[0], /contents: write/u);
      assert.match(messages[0], /secret APP_PRIVATE_KEY/u);
    },
  );

  withTempWorkflows(
    {
      "dispatch.yml": validAgentHelper.replace("workflow_call:", "workflow_dispatch:"),
      "undeclared.yml": validAgentHelper.replace(
        '      runner-role:\n        type: string\n        default: ""\n',
        "",
      ),
      "unsafe-default.yml": validAgentHelper.replace('default: ""', 'default: "SELF_HOSTED_AGENT"'),
      "freeform-label.yml": validAgentHelper
        .replace("runner-role:", "runner-label:")
        .replace(
          AGENT_ROLE_EXPRESSION,
          expr("inputs.runner-label || vars.RUNNER_ROLE_AGENT || 'ubuntu-24.04'"),
        ),
    },
    (root) => {
      const { findings } = checkRunnerRoles({ root, isPublic: false, checkVariables: false });
      assert.equal(findings.length, 4);
      for (const finding of findings) {
        assert.match(finding.message, /names no runner role/u);
      }
    },
  );

  withTempWorkflows(
    {
      "_execute-agent.yml": validAgentHelper,
      "public-pr.yml": [
        "name: Public PR",
        "on: pull_request",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  direct:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
        "  helper:",
        "    uses: $/.github/workflows/_execute-agent.yml",
        "    with:",
        "      runner-role: SELF_HOSTED_AGENT",
      ].join("\n"),
      "external-caller.yml": [
        "name: External Caller",
        "on: workflow_dispatch",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  checks:",
        "    uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1",
        "    with:",
        "      runner-role: SELF_HOSTED_AGENT",
      ].join("\n"),
    },
    (root) => {
      const publicMessages = checkRunnerRoles({ root, isPublic: true }).findings.map(
        (finding) => finding.message,
      );
      assert.ok(
        publicMessages.some((m) => m.includes("direct") && m.includes("untrusted public trigger")),
      );
      assert.ok(
        publicMessages.some((m) => m.includes("helper") && m.includes("untrusted public trigger")),
      );
      assert.ok(
        publicMessages.some(
          (m) => m.includes("run-agent") && m.includes("untrusted public trigger"),
        ),
      );
      assert.ok(
        publicMessages.some(
          (m) =>
            m.includes("checks") &&
            m.includes("passes runner role 'SELF_HOSTED_AGENT' to a shared workflow"),
        ),
      );

      const privateMessages = checkRunnerRoles({
        root,
        isPublic: false,
        variables: VALID_PRIVATE_VARS,
      }).findings.map((finding) => finding.message);
      assert.equal(privateMessages.length, 1);
      assert.match(
        privateMessages[0],
        /passes runner role 'SELF_HOSTED_AGENT' to a shared workflow/u,
      );
    },
  );
});

test("checkRunnerRoles blocks public pull_request/pull_request_target reachability, unallowlisted expressions, and allows verify-trigger gating", () => {
  const directSelfHostedHelper = [
    "name: Self-Hosted Helper",
    "on: workflow_call",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  run:",
    `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
    "    steps:",
    "      - run: echo ok",
  ].join("\n");

  withTempWorkflows(
    {
      "_self-hosted.yml": directSelfHostedHelper,
      "pr-calls-helper.yml": [
        "name: PR Calls Helper",
        "on: [push, pull_request]",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  call:",
        "    uses: $/.github/workflows/_self-hosted.yml",
      ].join("\n"),
      "pr-target-unguarded.yml": [
        "name: PR Target Unguarded",
        "on: pull_request_target",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  direct:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
      "pr-calls-missing.yml": [
        "name: PR Calls Missing",
        "on: pull_request",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  missing:",
        "    uses: ./.github/workflows/_missing.yml",
      ].join("\n"),
    },
    (root) => {
      const messages = checkRunnerRoles({ root, isPublic: true }).findings.map((f) => f.message);
      assert.ok(
        messages.some(
          (m) => m.includes("call") && m.includes(".github/workflows/_self-hosted.yml"),
        ),
      );
      assert.ok(messages.some((m) => m.includes("run") && m.includes("untrusted public trigger")));
      assert.ok(
        messages.some((m) => m.includes("direct") && m.includes("untrusted public trigger")),
      );
      assert.ok(messages.some((m) => m.includes("missing") && m.includes("cannot be resolved")));
    },
  );

  withTempWorkflows(
    {
      "_self-hosted.yml": directSelfHostedHelper,
      "pr-review-scalar.yml": [
        "name: PR Review Scalar",
        "on: pull_request_review",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  direct:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
      "pr-review-array.yml": [
        "name: PR Review Array",
        "on: [push, pull_request_review]",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  via-helper:",
        "    uses: $/.github/workflows/_self-hosted.yml",
      ].join("\n"),
      "pr-review-map.yml": [
        "name: PR Review Map",
        "on:",
        "  pull_request_review:",
        "    types: [submitted]",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  direct-map:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
      "issue-comment.yml": [
        "name: Issue Comment",
        "on: issue_comment",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  comment-run:",
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
      "bad-gates.yml": [
        "name: Bad Gates",
        "on: pull_request_target",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  gate:",
        "    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@v1",
        "  foreign-gate:",
        "    uses: evil-org/ci-workflows/.github/workflows/verify-trigger.yml@v1",
        "  disjunction-bypass:",
        "    needs: gate",
        `    if: ${expr("github.event_name == 'pull_request_target' || needs.gate.outputs.proceed == 'true'")}`,
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
        "  negated-bypass:",
        "    needs: gate",
        `    if: ${expr("!(needs.gate.outputs.proceed == 'true')")}`,
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
        "  foreign-owner-bypass:",
        "    needs: foreign-gate",
        `    if: ${expr("needs.foreign-gate.outputs.proceed == 'true'")}`,
        `    runs-on: ${expr("vars.RUNNER_ROLE_SELF_HOSTED_AGENT || 'self-hosted-agent'")}`,
        "    steps:",
        "      - run: echo ok",
      ].join("\n"),
    },
    (root) => {
      const messages = checkRunnerRoles({ root, isPublic: true }).findings.map((f) => f.message);
      for (const id of [
        "direct",
        "via-helper",
        "direct-map",
        "comment-run",
        "disjunction-bypass",
        "negated-bypass",
        "foreign-owner-bypass",
      ]) {
        assert.ok(
          messages.some((m) => m.includes(id) && m.includes("untrusted public trigger")),
          `expected untrusted public trigger finding for ${id}, got ${JSON.stringify(messages)}`,
        );
      }
    },
  );

  withTempWorkflows(
    {
      "_self-hosted.yml": directSelfHostedHelper,
      "pr-target-gated.yml": [
        "name: PR Target Gated",
        "on: pull_request_target",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  gate:",
        "    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@v1",
        "  run:",
        "    needs: gate",
        `    if: ${expr("!cancelled() && needs.gate.outputs.proceed == 'true'")}`,
        "    uses: $/.github/workflows/_self-hosted.yml",
      ].join("\n"),
    },
    (root) => {
      assert.deepEqual(checkRunnerRoles({ root, isPublic: true }).findings, []);
    },
  );

  withTempWorkflows(
    {
      "map-pr-and-call.yml": [
        "name: Map PR and Call",
        "on:",
        "  pull_request: {}",
        "  workflow_call:",
        "    inputs:",
        "      runner-role:",
        "        type: string",
        '        default: ""',
        "permissions:",
        "  contents: read",
        "jobs:",
        "  agent:",
        `    runs-on: ${AGENT_ROLE_EXPRESSION}`,
        "    steps:",
        "      - run: echo ok",
        "  helper-fallback:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("inputs.runner-role || 'SELF_HOSTED_AGENT'")}`,
        "  helper-head-ref:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("github.head_ref")}`,
        "  helper-lowercase:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("'self_hosted_agent'")}`,
        "  helper-arbitrary-output:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("needs.plan.outputs.role")}`,
      ].join("\n"),
    },
    (root) => {
      const messages = checkRunnerRoles({ root, isPublic: true }).findings.map((f) => f.message);
      assert.ok(
        messages.some((m) => m.includes("agent") && m.includes("untrusted public trigger")),
      );
      for (const id of [
        "helper-fallback",
        "helper-head-ref",
        "helper-lowercase",
        "helper-arbitrary-output",
      ]) {
        assert.ok(
          messages.some((m) => m.includes(id) && m.includes("passes dynamic runner-role")),
          `expected dynamic runner-role finding for ${id}, got ${JSON.stringify(messages)}`,
        );
      }
    },
  );

  withTempWorkflows(
    {
      "bad-expressions.yml": [
        "name: Bad Expressions",
        "on:",
        "  workflow_call:",
        "    inputs:",
        "      runner-role:",
        "        type: string",
        '        default: ""',
        "      machine:",
        "        type: string",
        '        default: ""',
        "permissions:",
        "  contents: read",
        "jobs:",
        "  typo:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("inputs.runner-role || 'SELFHOSTED_AGENT'")}`,
        "  nonexistent-literal:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("'NONEXISTENT'")}`,
        "  unrelated-input:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("inputs.machine")}`,
        "  github-context:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("github.head_ref")}`,
        "  bad-needs-output:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("needs.plan.outputs.role")}`,
        "  bad-needs-fallback:",
        "    uses: $/.github/workflows/_agent.yml",
        "    with:",
        `      runner-role: ${expr("needs.plan.outputs.fallback-runner-role || 'TYPO'")}`,
      ].join("\n"),
    },
    (root) => {
      const { findings } = checkRunnerRoles({
        root,
        isPublic: false,
        variables: VALID_PRIVATE_VARS,
      });
      assert.equal(findings.length, 6);
      for (const finding of findings) {
        assert.match(finding.message, /passes unknown runner role/u);
      }
    },
  );
});
