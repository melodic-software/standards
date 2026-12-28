import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse, stringify } from "yaml";

import { evaluateWorkflowIfComplexity } from "../components/policy-ratchets/lib/workflow-scanners.mjs";
import { diffCallers, ROOT, renderAllCallers } from "./render-workflow-callers.mjs";
import { evaluateExpression, formatExpression } from "./workflow-expression.mjs";

const CI_WORKFLOWS = "melodic-software/ci-workflows/.github";
const RUNNER_ROLES = JSON.parse(
  await readFile(new URL("../components/runner-roles/runner-roles.json", import.meta.url), "utf8"),
);
const LIGHT_ROLE = RUNNER_ROLES.roles.find((entry) => entry.role === "LIGHT");
const HOSTED_LIGHT_ROLE = RUNNER_ROLES.roles.find((entry) => entry.role === "HOSTED_LIGHT");
const LIGHT = `\${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`;
const HOSTED_LIGHT = `\${{ vars.RUNNER_ROLE_HOSTED_LIGHT || 'ubuntu-slim' }}`;
const CONTRACT_CALLER = "components/pr-check-contract/pr-check-contract.yml";
const HOSTED_CONTRACT_CALLER = "components/pr-check-contract/pr-check-contract-hosted.yml";
const LANES_ENABLED = `\${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}`;
const outputs = renderAllCallers();
const callers = Object.entries(outputs).map(([source, text]) => ({
  source,
  text,
  workflow: parse(text),
}));
const jobsOf = (source) => parse(outputs[source]).jobs;
const SYNCED_REVIEW_CALLERS = [
  "components/pr-review/on-pull-request-review.yml",
  "components/pr-review/on-pull-request-review-version-bump.yml",
];
const REVIEW_CALLERS = [...SYNCED_REVIEW_CALLERS, ".github/workflows/on-pull-request-review.yml"];

test("committed caller files match their templates", async () => {
  assert.deepEqual(await diffCallers(outputs), []);
});

test("light runner fallbacks match canonical runner-roles.json SSOT", () => {
  for (const [role, expression] of [
    [LIGHT_ROLE, LIGHT],
    [HOSTED_LIGHT_ROLE, HOSTED_LIGHT],
  ]) {
    assert.equal(role?.defaultRunner, "ubuntu-slim");
    assert.equal(expression, `\${{ vars.${role.variable} || '${role.defaultRunner}' }}`);
  }
});

test("no caller names a machine or passes a runner", () => {
  for (const { source, workflow } of callers) {
    const runner = source === HOSTED_CONTRACT_CALLER ? HOSTED_LIGHT : LIGHT;
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.deepEqual(
        Object.keys(job.with ?? {}).filter((input) => input.includes("runner")),
        [],
        `${source}#${id}`,
      );
      assert.equal(job["runs-on"], job.uses ? undefined : runner, `${source}#${id}`);
    }
  }
});

test("every caller job keeps the cache closed, starts from no permissions and runs ci-workflows main", () => {
  for (const { source, text, workflow } of callers) {
    assert.deepEqual(workflow.permissions, {}, source);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.equal(job["cache-mode"], "none", `${source}#${id}`);
      assert.ok(job.permissions, `${source}#${id}`);
    }
    const uses = [...text.matchAll(/^\s+uses: (.*)$/gmu)].map(([, reference]) => reference);
    assert.ok(uses.length > 0, source);
    for (const reference of uses) {
      assert.ok(reference.startsWith(`${CI_WORKFLOWS}/`) && reference.endsWith("@main"), reference);
    }
  }
});

test("no caller carries comments", () => {
  for (const { source, text } of callers) {
    assert.doesNotMatch(text, /^\s*#/mu, source);
  }
});

test("the CodeQL caller scans nightly and leaves the languages to the shared workflow", () => {
  const source = "components/codeql-scan/maintenance-scan-codeql.yml";
  const { on, concurrency, jobs } = parse(outputs[source]);
  assert.deepEqual(on.schedule, [{ cron: "17 7 * * *" }]);
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.deepEqual(jobs["maintenance-scan-codeql"].with, {
    force: `\${{ inputs.force || false }}`,
  });
});

test("the security-scan caller scans weekly with read-only access", () => {
  const { on, jobs } = parse(
    outputs["components/security-scan/maintenance-scan-secrets-and-code.yml"],
  );
  assert.match(on.schedule[0].cron, /^\d+ \d+ \* \* 0$/u);
  assert.deepEqual(jobs["maintenance-scan-secrets-and-code"].permissions, { contents: "read" });
});

test("the contract check is one short job with no options", () => {
  const { concurrency, jobs } = parse(outputs[CONTRACT_CALLER]);
  assert.equal(concurrency["cancel-in-progress"], false);
  const { steps, "timeout-minutes": minutes } = jobs["pr-check-contract"];
  assert.equal(minutes, 5);
  assert.deepEqual(steps, [
    {
      name: "Check pull-request contract",
      uses: `${CI_WORKFLOWS}/actions/pr-require-checks/check-pr-contract@main`,
    },
  ]);
});

test("the hosted contract check differs from the shared one only in its runner role", () => {
  assert.notEqual(outputs[HOSTED_CONTRACT_CALLER], outputs[CONTRACT_CALLER]);
  assert.equal(
    outputs[HOSTED_CONTRACT_CALLER],
    outputs[CONTRACT_CALLER].replace(LIGHT, () => HOSTED_LIGHT),
  );
});

test("the review callers start after PR Require Checks completes, on unlabeled, or manually, and use the reviews role's secrets", () => {
  for (const source of REVIEW_CALLERS) {
    const { on, jobs, "run-name": runName } = parse(outputs[source]);
    assert.deepEqual(
      Object.keys(on),
      ["workflow_run", "pull_request", "workflow_dispatch"],
      source,
    );
    assert.deepEqual(
      on.workflow_run,
      {
        workflows: ["PR Require Checks"],
        "branches-ignore": ["gh-readonly-queue/**"],
        types: ["completed"],
      },
      source,
    );
    assert.deepEqual(on.pull_request, { types: ["unlabeled", "ready_for_review"] }, source);
    assert.equal(
      runName,
      `\${{ github.event.workflow_run.actor.login == 'dependabot[bot]' && 'Dependabot' || 'PR' }} review \${{ github.event.workflow_run.head_sha || github.event.pull_request.head.sha || github.event.pull_request.number || inputs['pr-number'] }}`,
      source,
    );
    assert.deepEqual(
      evaluateWorkflowIfComplexity([
        { path: ".github/workflows/caller.yml", content: `run-name: ${runName}\n` },
      ]),
      [],
      `${source}#run-name`,
    );
    assert.equal(on.workflow_dispatch.inputs["head-sha"].default, "", source);
    const review = jobs["review-pull-request"];
    const resolvers = Object.keys(jobs).filter((id) => id.startsWith("resolve-"));
    assert.deepEqual(review.needs, ["verify-trigger", ...resolvers], source);
    const proceeds = resolvers.map((job) => `needs.${job}.outputs.proceed == 'true'`);
    const expected = proceeds.length > 1 ? `(${proceeds.join(" || ")})` : proceeds[0];
    assert.equal(review.if, `\${{ !cancelled() && ${expected} }}`, source);
    for (const output of ["pr-number", "head-sha"]) {
      const values = resolvers.map((job) => `needs.${job}.outputs.${output}`);
      assert.equal(review.with[output], `\${{ ${values.join(" || ")} }}`, source);
    }
    assert.equal(
      review.secrets.CLAUDE_CODE_OAUTH_TOKEN,
      `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
      source,
    );
    for (const value of [
      "vars.LANES_BROKER_URL",
      "vars.LANES_BROKER_AUDIENCE",
      "needs.verify-trigger.outputs.traceparent",
    ]) {
      assert.ok(review.with["options-json"].includes(`toJSON(${value} || '')`), source);
    }
  }
});

const REVIEW_RESOLVE_IF = `\${{ !cancelled() && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.label.name == 'needs-human' || github.event.label.name == 'do-not-merge') }}`;
const PR_UNBLOCK_IF = `\${{ !cancelled() && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'failure') && (github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec') }}`;
const RED_MAIN_IF = `\${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion != 'success') }}`;

test("the synced review callers resolve both triggers in one shared job", () => {
  for (const source of SYNCED_REVIEW_CALLERS) {
    const jobs = jobsOf(source);
    assert.equal(jobs["resolve-dependabot-review"], undefined, source);
    assert.deepEqual(
      jobs["resolve-review-trigger"],
      {
        name: "Resolve Review Trigger",
        needs: ["verify-trigger"],
        if: REVIEW_RESOLVE_IF,
        permissions: { actions: "read", "pull-requests": "read" },
        "cache-mode": "none",
        uses: `${CI_WORKFLOWS}/workflows/pr-review-resolve-trigger.yml@main`,
        with: {
          "verify-proceed": `\${{ needs.verify-trigger.outputs.proceed }}`,
          "pr-number": `\${{ inputs['pr-number'] }}`,
          "head-sha": `\${{ inputs['head-sha'] }}`,
          "require-checks-for-ready": "true",
        },
      },
      source,
    );
    assert.deepEqual(
      evaluateWorkflowIfComplexity([
        { path: ".github/workflows/on-pull-request-review.yml", content: outputs[source] },
      ]),
      [],
      source,
    );
  }
});

test("the synced review callers fit the 100-line limit that a consumer sets for workflow callers", () => {
  for (const source of SYNCED_REVIEW_CALLERS) {
    const lines = outputs[source].trimEnd().split("\n").length;
    assert.ok(lines <= 100, `${source}: ${lines} lines`);
  }
});

test("each caller forwards exactly the secrets it needs", () => {
  const claudeSecrets = ["CLAUDE_CODE_OAUTH_TOKEN", "FALLBACK_CLAUDE_CODE_OAUTH_TOKEN"];
  const adHocSecrets = [...claudeSecrets, "CODEX_AUTH_JSON", "OPENAI_API_KEY", "GEMINI_API_KEY"];
  const previewSecrets = ["PREVIEW_DEPLOY_TOKEN", "PREVIEW_DEPLOY_ACCOUNT_ID"];
  const secretsByJob = new Map([
    ["deploy-preview", previewSecrets],
    ["run-ad-hoc-agent", adHocSecrets],
    ["review-pull-request", claudeSecrets],
    ["unblock-pull-request", claudeSecrets],
    ["triage-work-item", claudeSecrets],
    ["explore", claudeSecrets],
    ["research", claudeSecrets],
    ["implement-work-item", claudeSecrets],
    ["run-gardening-schedule", claudeSecrets],
  ]);
  for (const { source, workflow } of callers) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.deepEqual(
        Object.keys(job.secrets ?? {}),
        secretsByJob.get(id) ?? [],
        `${source}#${id}`,
      );
    }
  }
});

test("opt-in lane callers wire verify-trigger and enforce explicit trigger guards", () => {
  const triage = parse(outputs["components/issue-triage/on-issue-triage.yml"]);
  assert.deepEqual(triage.on.issues, { types: ["opened", "reopened"] });
  assert.equal(
    triage.jobs["triage-work-item"].secrets.CLAUDE_CODE_OAUTH_TOKEN,
    `\${{ secrets.ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN }}`,
  );
  assert.ok(
    triage.jobs["triage-work-item"].with["options-json"].includes('"skip-handoff-artifact":true'),
  );
  assert.deepEqual(triage.jobs.explore.needs, ["verify-trigger", "triage-work-item"]);
  assert.ok(triage.jobs.explore.uses.endsWith("/explore.yml@main"));
  assert.ok(triage.jobs.explore.if.includes("should-invoke-investigation == 'true'"));
  assert.deepEqual(triage.jobs.research.needs, ["verify-trigger", "triage-work-item"]);
  assert.ok(triage.jobs.research.uses.endsWith("/research.yml@main"));
  assert.ok(triage.jobs.research.if.includes("should-invoke-investigation == 'true'"));

  const commandLabel = parse(outputs["components/command-label/on-command-label.yml"]);
  assert.deepEqual(commandLabel.on.issues, { types: ["labeled"] });
  assert.ok(commandLabel.jobs["verify-trigger"].if.includes("github.event.sender.type != 'Bot'"));
  assert.ok(
    commandLabel.jobs["verify-trigger"].if.includes(
      "(github.event_name != 'issues' || github.event.label.name == 'needs-exploration' || github.event.label.name == 'needs-research')",
    ),
  );
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      {
        path: ".github/workflows/on-command-label.yml",
        content: outputs["components/command-label/on-command-label.yml"],
      },
    ]),
    [],
  );
  assert.ok(commandLabel.jobs.explore.uses.endsWith("/explore.yml@main"));
  assert.ok(commandLabel.jobs.research.uses.endsWith("/research.yml@main"));

  const admission = parse(outputs["components/work-admission/on-work-admission.yml"]);
  assert.deepEqual(Object.keys(admission.on), ["workflow_run", "schedule", "workflow_dispatch"]);
  assert.deepEqual(admission.on.workflow_run, {
    workflows: ["On Issue Triage", "PR Require Checks"],
    branches: ["main"],
    types: ["completed"],
  });
  assert.deepEqual(admission.on.schedule, [{ cron: "23 4 * * *" }]);
  assert.equal(admission.jobs["admit-work-items-scheduled"], undefined);
  assert.ok(admission.jobs["admit-work-items"].uses.endsWith("/admit-work-items.yml@main"));
  assert.ok(admission.jobs["admit-work-items"].if.includes("github.event_name == 'schedule'"));
  assert.ok(
    !admission.jobs["admit-work-items"].if.includes("CI_BUDGET_ACTIVE_TIER"),
    "schedule/workflow_dispatch admission must stay unaffected by CI_BUDGET_ACTIVE_TIER",
  );
  const reactiveAdmission = admission.jobs["admit-work-items-reactive"];
  assert.ok(reactiveAdmission.uses.endsWith("/admit-work-items.yml@main"));
  assert.ok(reactiveAdmission.if.includes("github.event.workflow_run.conclusion == 'success'"));
  assert.ok(
    reactiveAdmission.if.includes(
      "github.event.workflow_run.head_repository.full_name == github.repository",
    ),
  );
  assert.ok(
    reactiveAdmission.if.includes(
      "contains(' issues push schedule workflow_dispatch ', format(' {0} ', github.event.workflow_run.event))",
    ),
  );
  assert.ok(
    reactiveAdmission.if.includes(
      "(github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec')",
    ),
  );
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      {
        path: ".github/workflows/on-work-admission.yml",
        content: outputs["components/work-admission/on-work-admission.yml"],
      },
    ]),
    [],
  );

  const implement = parse(outputs["components/work-implement/on-work-implement.yml"]);
  assert.deepEqual(implement.on.issues, { types: ["field_added"] });
  assert.deepEqual(implement.on.workflow_run.branches, ["main"]);
  assert.ok(
    implement.jobs["verify-trigger"].if.includes(
      "github.event.issue_field_value.option.name == 'agent-ready'",
    ),
  );
  assert.ok(
    implement.jobs["verify-trigger"].if.includes(
      "github.event.workflow_run.conclusion == 'success'",
    ),
  );
  assert.ok(
    implement.jobs["verify-trigger"].if.includes(
      "github.event.workflow_run.event != 'pull_request'",
    ),
  );
  assert.ok(implement.jobs["implement-work-item"].if.includes("agent-ready"));
  assert.ok(
    implement.jobs["implement-work-item"].with["options-json"].includes(
      "toJSON(vars.LANES_BROKER_URL || '')",
    ),
  );
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      {
        path: ".github/workflows/on-work-implement.yml",
        content: outputs["components/work-implement/on-work-implement.yml"],
      },
    ]),
    [],
  );

  const adHoc = parse(outputs["components/ad-hoc-agent/on-ad-hoc-agent.yml"]);
  assert.deepEqual(Object.keys(adHoc.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(adHoc.on.workflow_dispatch.inputs), [
    "capability",
    "mode",
    "hold",
    "task_instructions",
    "issue_artifact_ref",
    "exclude_paths",
    "context_repos",
    "context_repo_ids",
    "prefetch_urls",
    "base_branch",
  ]);
  assert.deepEqual(adHoc.on.workflow_dispatch.inputs.mode.options, [
    "readonly",
    "verify",
    "draft-pr",
    "pr",
  ]);
  assert.equal(adHoc.on.workflow_dispatch.inputs.mode.default, "readonly");
  assert.match(adHoc.on.workflow_dispatch.inputs.mode.description, /\bverify\b/u);
  assert.equal(adHoc.on.workflow_dispatch.inputs.hold.type, "boolean");
  assert.equal(adHoc.on.workflow_dispatch.inputs.hold.default, false);
  assert.ok(adHoc.jobs["run-ad-hoc-agent"].with["options-json"].includes('"hold":{5}'));
  assert.ok(
    adHoc.jobs["run-ad-hoc-agent"].with["options-json"].includes(
      "toJSON(vars.LANES_BROKER_URL || '')",
    ),
  );
  assert.equal(adHoc.on.workflow_dispatch.inputs.capability.default, undefined);
  assert.equal(
    adHoc.jobs["run-ad-hoc-agent"].with.capability,
    `\${{ inputs.capability || 'custom' }}`,
  );
  assert.ok(
    adHoc.jobs["run-ad-hoc-agent"].if.includes(
      "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
    ),
  );
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      {
        path: ".github/workflows/on-ad-hoc-agent.yml",
        content: outputs["components/ad-hoc-agent/on-ad-hoc-agent.yml"],
      },
      {
        path: ".github/workflows/pr-verify-stateful.yml",
        content: outputs["components/stateful-verify/pr-verify-stateful.yml"],
      },
    ]),
    [],
  );
  assert.ok(adHoc.jobs["run-ad-hoc-agent"].uses.endsWith("/ad-hoc-agent.yml@main"));
  assert.ok(Object.keys(adHoc.on.workflow_dispatch.inputs).length <= 10);
  assert.deepEqual(adHoc.jobs["run-ad-hoc-agent"].secrets, {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
    CODEX_AUTH_JSON: `\${{ secrets.CODEX_AUTH_JSON }}`,
    OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
    GEMINI_API_KEY: `\${{ secrets.GEMINI_API_KEY }}`,
  });

  const stateful = parse(outputs["components/stateful-verify/pr-verify-stateful.yml"]);
  assert.deepEqual(Object.keys(stateful.on), ["pull_request", "workflow_dispatch"]);
  assert.ok(stateful.jobs["verify-stateful"].uses.endsWith("/pr-verify-stateful.yml@main"));
  assert.equal(stateful.jobs["verify-stateful"].with["attach-pr-artifact"], true);
});

test("only the version-bump variants merge, and only their own app's version bumps", () => {
  for (const [source, app] of [
    ["components/pr-review/on-pull-request-review.yml", undefined],
    ["components/pr-review/on-pull-request-review-version-bump.yml", "melodic-ai"],
    [".github/workflows/on-pull-request-review.yml", "melodic-standards-sync"],
  ]) {
    const job = jobsOf(source)["pr-automerge-version-bump"];
    assert.equal(job !== undefined, app !== undefined, source);
    if (app) {
      assert.deepEqual(job.needs, ["resolve-review-trigger", "review-pull-request"], source);
      assert.equal(job.with["app-slug"], app, source);
      for (const guard of [
        "needs.review-pull-request.outputs.pipeline-outcome == 'pass'",
        `needs.resolve-review-trigger.outputs.pr-author == '${app}[bot]'`,
        "startsWith(needs.resolve-review-trigger.outputs.head-ref, 'version-bump/')",
      ]) {
        assert.ok(job.if.includes(guard), `${source}: ${guard}`);
      }
    }
  }
});

for (const source of [...REVIEW_CALLERS, "components/pr-unblock/on-pull-request-unblock.yml"]) {
  test(`${source} keeps workflow_run completions on main eligible`, () => {
    const { on } = parse(outputs[source]);
    assert.equal(on.workflow_run["branches-ignore"].includes("main"), false);
  });
}

test("standards uses the synced unblock caller and enables both switches", async () => {
  const config = JSON.parse(await readFile(path.join(ROOT, "automation.json"), "utf8"));
  assert.equal(config.capabilities["unblock-pull-request"].enabled, true);
  assert.equal(config.stages["pull-request-unblocking"].enabled, true);
  assert.equal(
    outputs[".github/workflows/on-pull-request-unblock.yml"],
    outputs["components/pr-unblock/on-pull-request-unblock.yml"],
  );
});

test("the unblock caller reacts to finished checks with the automations role's secret", () => {
  const { on, jobs } = parse(outputs["components/pr-unblock/on-pull-request-unblock.yml"]);
  assert.deepEqual(on.workflow_run, {
    workflows: ["On Pull Request Review", "PR Require Checks"],
    "branches-ignore": ["gh-readonly-queue/**"],
    types: ["completed"],
  });
  const { concurrency, permissions, secrets, with: inputs } = jobs["unblock-pull-request"];
  assert.equal(concurrency["cancel-in-progress"], false);
  assert.deepEqual(permissions, {
    actions: "read",
    checks: "read",
    contents: "read",
    "id-token": "write",
    "pull-requests": "read",
  });
  assert.equal(
    secrets.CLAUDE_CODE_OAUTH_TOKEN,
    `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
  );
  assert.ok(inputs["options-json"].includes('"budget-tier":{6}'));
  assert.ok(inputs["options-json"].includes("toJSON(vars.CI_BUDGET_ACTIVE_TIER || '')"));
  assert.ok(inputs["options-json"].includes("toJSON(vars.LANES_BROKER_URL || '')"));
});

test("red-main recovery starts from finished checks on main and skips passing workflow runs", () => {
  const { on, jobs } = parse(outputs["components/red-main-recovery/on-red-main-recovery.yml"]);
  assert.deepEqual(on.workflow_run.branches, ["main"]);
  assert.equal(jobs["recover-red-main"].if, RED_MAIN_IF);
  assert.equal(
    jobs["recover-red-main"].with["close-cleared"],
    `\${{ inputs['close-cleared'] || false }}`,
  );
  assert.deepEqual(jobs["recover-red-main"].permissions, {
    actions: "read",
    checks: "read",
    contents: "read",
    "id-token": "write",
    issues: "write",
    "pull-requests": "write",
  });
});

test("telemetry schedule runs weekly on Mondays", () => {
  const { on } = parse(outputs["components/telemetry-schedule/on-telemetry-schedule.yml"]);
  assert.deepEqual(on.schedule, [{ cron: "13 5 * * 1" }]);
});

test("the agent jobs stay within the operator limit and leave the trigger to the called workflow", () => {
  for (const [source, id, expectedIf] of [
    ["components/pr-unblock/on-pull-request-unblock.yml", "unblock-pull-request", PR_UNBLOCK_IF],
    ["components/red-main-recovery/on-red-main-recovery.yml", "recover-red-main", RED_MAIN_IF],
    ["components/telemetry-schedule/on-telemetry-schedule.yml", "analyze-telemetry", LANES_ENABLED],
  ]) {
    const job = jobsOf(source)[id];
    assert.equal(job.if, expectedIf, source);
    assert.equal(
      job.with["verify-proceed"],
      `\${{ needs.verify-trigger.outputs.proceed || 'false' }}`,
      source,
    );
    const content = stringify({ jobs: { [id]: { if: job.if } } });
    const file = { path: ".github/workflows/caller.yml", content };
    assert.deepEqual(evaluateWorkflowIfComplexity([file]), [], source);
  }
});

test("every concurrency group fits the operator limit of the repositories that receive it", () => {
  for (const { source, workflow } of callers) {
    for (const [id, { concurrency }] of Object.entries(workflow.jobs)) {
      const content = stringify({ jobs: { [id]: { concurrency } } });
      const file = { path: ".github/workflows/caller.yml", content };
      assert.deepEqual(evaluateWorkflowIfComplexity([file]), [], `${source}#${id}`);
    }
  }
});

const evaluateGroup = (group, contexts) =>
  group.replace(/\$\{\{(.*?)\}\}/gu, (_, expression) => evaluateExpression(expression, contexts));

const groupOf = (
  { name, jobs },
  id,
  { event, runEvent, pullRequest, displayTitle, proceed },
  runId,
) =>
  evaluateGroup(jobs[id].concurrency.group, {
    github: {
      workflow: name,
      event_name: event,
      run_id: runId,
      event: {
        workflow_run: runEvent && {
          event: runEvent,
          display_title: displayTitle,
          pull_requests: pullRequest ? [{ number: pullRequest }] : [],
        },
      },
    },
    inputs: event === "workflow_dispatch" ? { "pr-number": pullRequest } : {},
    needs: { "verify-trigger": { outputs: { proceed } } },
  });

const manual = (proceed) => ({ event: "workflow_dispatch", pullRequest: "7", proceed });
const afterRunOf = (runEvent, pullRequest, displayTitle) => ({
  event: "workflow_run",
  runEvent,
  pullRequest,
  displayTitle,
});
const REFUSED_MANUAL_RUNS = [manual("false"), manual(undefined)];

for (const { sources, id, automatic, refused } of [
  {
    sources: ["components/pr-unblock/on-pull-request-unblock.yml"],
    id: "unblock-pull-request",
    automatic: [afterRunOf("pull_request", 7)],
    refused: [afterRunOf("push"), afterRunOf("pull_request", undefined, "7")],
  },
  {
    sources: [
      "components/red-main-recovery/on-red-main-recovery.yml",
      ".github/workflows/on-red-main-recovery.yml",
    ],
    id: "recover-red-main",
    automatic: [afterRunOf("push"), afterRunOf("schedule")],
    refused: [afterRunOf("pull_request"), afterRunOf("workflow_dispatch")],
  },
  {
    sources: [
      "components/telemetry-schedule/on-telemetry-schedule.yml",
      ".github/workflows/on-telemetry-schedule.yml",
    ],
    id: "analyze-telemetry",
    automatic: [{ event: "schedule" }],
    refused: [],
  },
]) {
  for (const source of sources) {
    test(`${source} lets accepted runs wait for each other, and no refused run can replace a waiting one`, async () => {
      const workflow = parse(await readFile(path.join(ROOT, source), "utf8"));
      const groupsOf = (runs) => runs.map((run, index) => groupOf(workflow, id, run, index + 1));
      const [accepted, ...others] = new Set(groupsOf([manual("true"), ...automatic]));
      assert.deepEqual(others, []);
      assert.equal(groupsOf([...REFUSED_MANUAL_RUNS, ...refused]).includes(accepted), false);
      assert.equal(workflow.concurrency, undefined);
    });
  }
}

test("ad-hoc-agent-caller forwards context_repos, context_repo_ids, and prefetch_urls within if-complexity cap", () => {
  const source = "components/ad-hoc-agent/on-ad-hoc-agent.yml";
  const workflow = parse(outputs[source]);
  for (const key of ["context_repos", "context_repo_ids", "prefetch_urls"]) {
    assert.equal(workflow.on.workflow_dispatch.inputs[key]?.default, "", key);
  }
  const job = workflow.jobs["run-ad-hoc-agent"];
  assert.ok(
    job.if.includes(
      "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
    ),
  );
  for (const optKey of ["context-repos", "context-repo-ids", "prefetch-urls"]) {
    assert.ok(job.with["options-json"].includes(`"${optKey}"`), optKey);
  }
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      { path: ".github/workflows/on-ad-hoc-agent.yml", content: outputs[source] },
    ]),
    [],
  );
});

const gardeningSource = "components/gardening-schedule/on-gardening-schedule.yml";
const gardening = parse(outputs[gardeningSource]);
const expectedGardeningRuns = [
  { schedule: "17 6 * * 1", capability: "simplify-code", mode: "draft-pr" },
  { schedule: "17 6 * * 2", capability: "tidy-code", mode: "draft-pr" },
  { schedule: "17 6 * * 3", capability: "perf-hill-climb", mode: "readonly" },
  { schedule: "17 6 * * 4", capability: "retro-audit", mode: "readonly" },
  { schedule: "17 6 * * 5", capability: "doc-ablation", mode: "readonly" },
];

test("gardening-schedule-caller triggers Mon-Fri and on workflow_dispatch with default-branch guard within if-complexity cap", () => {
  assert.deepEqual(
    gardening.on.schedule,
    expectedGardeningRuns.map(({ schedule }) => ({ cron: schedule })),
  );
  assert.deepEqual(gardening.concurrency, {
    group: `\${{ github.workflow }}`,
    "cancel-in-progress": false,
    queue: "max",
  });
  const { capability, mode } = gardening.on.workflow_dispatch.inputs;
  assert.equal(capability.default, "simplify-code");
  assert.deepEqual(capability.options, [
    ...expectedGardeningRuns.map((run) => run.capability),
    "scan-architecture",
  ]);
  assert.deepEqual(mode.options, ["readonly", "draft-pr"]);
  assert.equal(mode.default, "readonly");
  const job = gardening.jobs["run-gardening-schedule"];
  assert.ok(job.uses.endsWith("/ad-hoc-agent.yml@main"));
  assert.ok(
    job.if.includes(
      "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
    ),
  );
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      { path: ".github/workflows/on-gardening-schedule.yml", content: outputs[gardeningSource] },
    ]),
    [],
  );
});

const evaluateWorkflowValue = (value, contexts) =>
  evaluateExpression(value.slice("${{".length, -"}}".length), {
    format: formatExpression,
    toJSON: JSON.stringify,
    ...contexts,
  });

const gardeningInputsOf = ({ schedule, inputs = {} }) => {
  const { with: values } = gardening.jobs["run-gardening-schedule"];
  const contexts = {
    github: { event: { schedule } },
    inputs,
    vars: { LANES_BROKER_URL: "https://broker.example", LANES_BROKER_AUDIENCE: "broker" },
  };
  const evaluate = (value) => evaluateWorkflowValue(value, contexts);
  return {
    capability: evaluate(values.capability),
    mode: evaluate(values.mode),
    options: JSON.parse(evaluate(values["options-json"])),
  };
};

for (const { schedule, capability, mode } of expectedGardeningRuns) {
  test(`the gardening schedule ${schedule} runs ${capability} in ${mode} mode with at most one open pull request`, () => {
    assert.deepEqual(gardeningInputsOf({ schedule }), {
      capability,
      mode,
      options: {
        role: "automations",
        "config-path": "automation.json",
        "broker-url": "https://broker.example",
        "broker-audience": "broker",
        "max-open-prs": 1,
      },
    });
  });
}

test("a manual gardening run keeps the operator's choices", () => {
  const { inputs } = gardening.on.workflow_dispatch;
  for (const capability of inputs.capability.options) {
    for (const mode of inputs.mode.options) {
      const run = gardeningInputsOf({ inputs: { capability, mode } });
      assert.equal(run.capability, capability);
      assert.equal(run.mode, mode);
    }
  }
});

test("a gardening run without a known schedule or a chosen mode stays readonly", () => {
  for (const schedule of [undefined, "0 0 * * 0"]) {
    const run = gardeningInputsOf({ schedule });
    assert.equal(run.capability, "simplify-code");
    assert.equal(run.mode, "readonly");
  }
});

const previewDeploy = callers.find(
  ({ source }) => source === "components/preview-deploy/on-preview-deploy.yml",
);
const previewJob = previewDeploy.workflow.jobs["deploy-preview"];

test("preview-deploy-caller gates pull_request on same-repo preview label and exposes de-vendored workflow_dispatch within if-complexity cap", () => {
  const { workflow, text } = previewDeploy;
  assert.deepEqual(Object.keys(workflow.on), ["pull_request", "workflow_dispatch"]);
  assert.deepEqual(workflow.on.pull_request, {
    types: ["labeled", "synchronize", "reopened"],
  });
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), [
    "lifecycle",
    "project_name",
    "build_dir",
    "target_number",
    "preview_alias",
  ]);
  assert.equal(workflow.on.workflow_dispatch.inputs.lifecycle.type, "choice");
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.lifecycle.options, [
    "ephemeral",
    "persistent",
  ]);
  assert.equal(workflow.on.workflow_dispatch.inputs.lifecycle.default, "ephemeral");
  assert.equal(workflow.on.workflow_dispatch.inputs.build_dir.default, "dist");
  assert.equal(
    workflow.concurrency.group,
    `\${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}`,
  );
  assert.ok(previewJob.uses.endsWith("/release-deploy-preview.yml@main"));
  assert.deepEqual(previewJob.permissions, {
    contents: "read",
    issues: "write",
    "pull-requests": "write",
  });
  assert.ok(previewJob.if.includes("github.event_name == 'workflow_dispatch'"));
  assert.ok(
    previewJob.if.includes("github.event.pull_request.head.repo.full_name == github.repository"),
  );
  assert.ok(previewJob.if.includes("contains(github.event.pull_request.labels.*.name, 'preview')"));
  assert.deepEqual(previewJob.secrets, {
    PREVIEW_DEPLOY_TOKEN: `\${{ secrets.PREVIEW_DEPLOY_TOKEN }}`,
    PREVIEW_DEPLOY_ACCOUNT_ID: `\${{ secrets.PREVIEW_DEPLOY_ACCOUNT_ID }}`,
  });
  assert.doesNotMatch(text, /CLOUDFLARE_/u);
  assert.deepEqual(
    evaluateWorkflowIfComplexity([
      { path: ".github/workflows/on-preview-deploy.yml", content: text },
    ]),
    [],
  );
});

function previewInputsOf(github, inputs = {}) {
  const values = {};
  for (const [key, value] of Object.entries(previewJob.with)) {
    values[key] = value.startsWith("${{")
      ? evaluateWorkflowValue(value, { github, inputs })
      : value;
  }
  return { ...values, "options-json": JSON.parse(values["options-json"]) };
}

test("a preview on a pull request targets its head without dispatch inputs", () => {
  const github = {
    event_name: "pull_request",
    event: { pull_request: { number: 42, head: { sha: "head" } } },
    sha: "merge",
  };
  assert.deepEqual(previewInputsOf(github), {
    provider: "cloudflare-workers-assets",
    lifecycle: "ephemeral",
    "project-name": "",
    "build-dir": "dist",
    "target-number": "42",
    "commit-sha": "head",
    "options-json": { "preview-alias": "", "target-kind": "pr" },
  });
});

const manualPreview = { event_name: "workflow_dispatch", sha: "dispatch" };

test("a manual preview leaves the target kind to the reusable workflow", () => {
  const inputs = {
    lifecycle: "persistent",
    project_name: "docs-site",
    build_dir: "public",
    target_number: "24",
    preview_alias: "",
  };
  assert.deepEqual(previewInputsOf(manualPreview, inputs), {
    provider: "cloudflare-workers-assets",
    lifecycle: "persistent",
    "project-name": "docs-site",
    "build-dir": "public",
    "target-number": "24",
    "commit-sha": "dispatch",
    "options-json": { "preview-alias": "", "target-kind": "" },
  });
});

test("a manual preview without a target keeps the alias in a single JSON value", () => {
  for (const alias of ["", "demo", 'demo"\\\n{1}","target-kind":"pr']) {
    const values = previewInputsOf(manualPreview, { preview_alias: alias, target_number: "" });
    assert.equal(values["target-number"], "");
    assert.deepEqual(values["options-json"], { "preview-alias": alias, "target-kind": "" });
  }
});

test("diffCallers reports edited and missing caller files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-callers-"));
  try {
    const [first, second, ...rest] = Object.entries(outputs);
    await mkdir(path.join(root, path.dirname(first[0])), { recursive: true });
    await writeFile(path.join(root, first[0]), `${first[1]}# drift\n`);
    for (const [relative, text] of rest) {
      await mkdir(path.join(root, path.dirname(relative)), { recursive: true });
      await writeFile(path.join(root, relative), text);
    }
    const drift = await diffCallers(outputs, root);
    assert.deepEqual(drift, [`${first[0]}: differs from its template`, `${second[0]}: missing`]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
