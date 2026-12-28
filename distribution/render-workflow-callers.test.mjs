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
// Rendered once and shared by the tests in this file.
const outputs = renderAllCallers();
const callers = Object.entries(outputs).map(([source, text]) => ({
  source,
  text,
  workflow: parse(text),
}));
const callerJobs = callers.flatMap(({ source, workflow }) =>
  Object.entries(workflow.jobs).map(([id, job]) => ({ source, id, job })),
);
const workflows = Object.fromEntries(callers.map(({ source, workflow }) => [source, workflow]));
const jobsOf = (source) => workflows[source].jobs;
const evaluateWorkflowValue = (value, contexts) =>
  evaluateExpression(value.slice("${{".length, -"}}".length), {
    format: formatExpression,
    toJSON: JSON.stringify,
    ...contexts,
  });
const SYNCED_REVIEW_CALLERS = [
  "components/pr-review/on-pull-request-review.yml",
  "components/pr-review/on-pull-request-review-version-bump.yml",
];
const AD_HOC_CALLER = "components/ad-hoc-agent/on-ad-hoc-agent.yml";
const UNBLOCK_CALLER = "components/pr-unblock/on-pull-request-unblock.yml";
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

test("callers start with no permissions, close the cache and use workflows at @v1 and actions at @main", () => {
  for (const { source, text, workflow } of callers) {
    assert.deepEqual(workflow.permissions, {}, source);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.equal(job["cache-mode"], "none", `${source}#${id}`);
      assert.ok(job.permissions, `${source}#${id}`);
    }
    const uses = [...text.matchAll(/^\s+uses: (.*)$/gmu)].map(([, reference]) => reference);
    assert.ok(uses.length > 0, source);
    for (const reference of uses) {
      const reusable = reference.startsWith(`${CI_WORKFLOWS}/workflows/`);
      assert.ok(reusable || reference.startsWith(`${CI_WORKFLOWS}/actions/`), reference);
      assert.ok(reference.endsWith(reusable ? "@v1" : "@main"), reference);
    }
  }
});

test("no caller carries comments", () => {
  for (const { source, text } of callers) {
    assert.doesNotMatch(text, /^\s*#/mu, source);
  }
});

test("the hosted contract check differs from the shared one only in its runner role", () => {
  assert.notEqual(outputs[HOSTED_CONTRACT_CALLER], outputs[CONTRACT_CALLER]);
  assert.equal(
    outputs[HOSTED_CONTRACT_CALLER],
    outputs[CONTRACT_CALLER].replace(LIGHT, () => HOSTED_LIGHT),
  );
});

test("review callers pass the resolved pull request and head to the review job", () => {
  for (const source of REVIEW_CALLERS) {
    const { on, jobs, "run-name": runName } = workflows[source];
    assert.deepEqual(
      Object.keys(on),
      ["workflow_run", "pull_request", "workflow_dispatch"],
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
    assert.deepEqual(review.needs, ["resolve-review-trigger"], source);
    assert.equal(
      review.if,
      `\${{ !cancelled() && needs.resolve-review-trigger.outputs.proceed == 'true' }}`,
      source,
    );
    for (const output of ["pr-number", "head-sha"]) {
      assert.equal(
        review.with[output],
        `\${{ needs.resolve-review-trigger.outputs.${output} }}`,
        source,
      );
    }
    for (const value of ["vars.LANES_BROKER_URL", "vars.LANES_BROKER_AUDIENCE"]) {
      assert.ok(review.with["options-json"].includes(`toJSON(${value} || '')`), source);
    }
  }
});

const REVIEW_RESOLVE_IF = `\${{ !cancelled() && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.label.name == 'needs-human' || github.event.label.name == 'do-not-merge') }}`;
const PR_UNBLOCK_IF = `\${{ !cancelled() && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'failure') && (github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec') }}`;
const RED_MAIN_IF = `\${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion != 'success') }}`;

test("the review callers delegate verification to one read-only resolver", () => {
  for (const source of REVIEW_CALLERS) {
    const jobs = jobsOf(source);
    assert.equal(Object.hasOwn(jobs, "verify-trigger"), false, source);
    assert.equal(jobs["resolve-dependabot-review"], undefined, source);
    const resolver = jobs["resolve-review-trigger"];
    assert.equal(Object.hasOwn(resolver, "needs"), false, source);
    assert.equal(resolver.if, REVIEW_RESOLVE_IF, source);
    assert.equal(
      resolver.uses,
      `${CI_WORKFLOWS}/workflows/pr-review-resolve-trigger.yml@v1`,
      source,
    );
    assert.deepEqual(resolver.permissions, { actions: "read", "pull-requests": "read" }, source);
    assert.deepEqual(
      resolver.with,
      {
        "pr-number": `\${{ inputs['pr-number'] }}`,
        "head-sha": `\${{ inputs['head-sha'] }}`,
        "require-checks-for-ready": "true",
      },
      source,
    );
  }
});

test("review options forward the resolver's traceparent or an empty string", () => {
  for (const source of REVIEW_CALLERS) {
    const options = jobsOf(source)["review-pull-request"].with["options-json"];
    for (const traceparent of ["review-trace", undefined]) {
      const json = evaluateWorkflowValue(options, {
        inputs: {},
        vars: {},
        needs: { "resolve-review-trigger": { outputs: { traceparent } } },
      });
      assert.equal(JSON.parse(json).traceparent, traceparent ?? "", source);
    }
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
  const claudeTokenByJob = new Map([
    ["review-pull-request", "REVIEWS_CLAUDE_CODE_OAUTH_TOKEN"],
    ["triage-work-item", "ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN"],
  ]);
  const sourceOf = (id, secret) =>
    secret === "CLAUDE_CODE_OAUTH_TOKEN"
      ? (claudeTokenByJob.get(id) ?? "AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN")
      : secret;
  for (const { source, id, job } of callerJobs) {
    const expected = (secretsByJob.get(id) ?? []).map((secret) => [
      secret,
      `\${{ secrets.${sourceOf(id, secret)} }}`,
    ]);
    assert.deepEqual(job.secrets ?? {}, Object.fromEntries(expected), `${source}#${id}`);
  }
});

test("each caller job holds only the write permissions it needs", () => {
  const writesByJob = new Map([
    ["admit-work-items", ["id-token", "issues"]],
    ["admit-work-items-reactive", ["id-token", "issues"]],
    ["analyze-telemetry", ["id-token", "issues"]],
    ["deploy-preview", ["issues", "pull-requests"]],
    ["explore", ["id-token", "issues"]],
    ["implement-work-item", ["id-token"]],
    ["maintenance-scan-codeql", ["security-events"]],
    ["pr-automerge-version-bump", ["contents", "pull-requests"]],
    ["pr-check-contract", ["pull-requests"]],
    ["recover-red-main", ["id-token", "issues", "pull-requests"]],
    ["research", ["id-token", "issues"]],
    ["review-pull-request", ["id-token", "issues", "pull-requests"]],
    ["run-ad-hoc-agent", ["id-token"]],
    ["run-gardening-schedule", ["id-token"]],
    ["triage-work-item", ["id-token", "issues"]],
    ["unblock-pull-request", ["id-token"]],
    ["verify-stateful", ["pull-requests"]],
  ]);
  for (const { source, id, job } of callerJobs) {
    const writes = Object.keys(job.permissions).filter(
      (scope) => job.permissions[scope] !== "read",
    );
    assert.deepEqual(new Set(writes), new Set(writesByJob.get(id)), `${source}#${id}`);
  }
});

test("each lane checks both switches locally or through a shared workflow", () => {
  const jobsOutsideLanes = new Set([
    "deploy-preview",
    "maintenance-scan-codeql",
    "maintenance-scan-secrets-and-code",
    "pr-check-contract",
    "verify-stateful",
  ]);
  const laneStarts = callerJobs.filter(({ id, job }) => !job.needs && !jobsOutsideLanes.has(id));
  assert.ok(laneStarts.length > 0);
  for (const { source, id, job } of laneStarts) {
    if (id === "verify-trigger" && job.with?.["run-when-disabled"] === false) {
      assert.equal(job.uses, `${CI_WORKFLOWS}/workflows/verify-trigger.yml@v1`, source);
      continue;
    }
    if (id === "admit-work-items-reactive") {
      assert.equal(job.uses, `${CI_WORKFLOWS}/workflows/admit-work-items.yml@v1`, source);
      continue;
    }
    if (id === "resolve-review-trigger") {
      assert.equal(job.uses, `${CI_WORKFLOWS}/workflows/pr-review-resolve-trigger.yml@v1`, source);
      continue;
    }
    for (const lane of ["AUTOMATION_LANES_ENABLED", "AUTOMATION_LANES_REPO_ENABLED"]) {
      assert.ok(job.if.includes(`vars.${lane} == 'true'`), `${source}#${id}: ${lane}`);
    }
  }
});

test("a caller refuses the triggers it cannot trust", () => {
  const onDefaultBranch =
    "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)";
  const agentReady = "github.event.issue_field_value.option.name == 'agent-ready'";
  const runSucceeded = "github.event.workflow_run.conclusion == 'success'";
  const guardsByJob = {
    [`${AD_HOC_CALLER}#run-ad-hoc-agent`]: [onDefaultBranch],
    "components/command-label/on-command-label.yml#verify-trigger": [
      "github.event.sender.type != 'Bot'",
    ],
    "components/preview-deploy/on-preview-deploy.yml#deploy-preview": [
      "github.event.pull_request.head.repo.full_name == github.repository",
      "contains(github.event.pull_request.labels.*.name, 'preview')",
    ],
    "components/work-admission/on-work-admission.yml#admit-work-items-reactive": [
      runSucceeded,
      "github.event.workflow_run.head_repository.full_name == github.repository",
      "contains(' issues push schedule workflow_dispatch ', format(' {0} ', github.event.workflow_run.event))",
    ],
    "components/work-implement/on-work-implement.yml#implement-work-item": [agentReady],
    "components/work-implement/on-work-implement.yml#verify-trigger": [
      agentReady,
      runSucceeded,
      "github.event.workflow_run.event != 'pull_request'",
    ],
  };
  for (const [name, guards] of Object.entries(guardsByJob)) {
    const [source, id] = name.split("#");
    const condition = jobsOf(source)[id].if;
    for (const guard of guards) {
      assert.ok(condition.includes(guard), `${name}: ${guard}`);
    }
  }
});

test("the ad hoc caller offers verify mode and defaults to readonly", () => {
  const { mode } = workflows[AD_HOC_CALLER].on.workflow_dispatch.inputs;
  assert.deepEqual(mode.options, ["readonly", "verify", "draft-pr", "pr"]);
  assert.equal(mode.default, "readonly");
  assert.match(mode.description, /\bverify\b/u);
});

test("every caller fits the expression operator limit of the repositories that receive it", () => {
  const files = callers.map(({ source, text }) => ({
    path: `.github/workflows/${path.posix.basename(source)}`,
    content: text,
  }));
  assert.deepEqual(evaluateWorkflowIfComplexity(files), []);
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

for (const source of [...REVIEW_CALLERS, UNBLOCK_CALLER]) {
  test(`${source} keeps workflow_run completions on main eligible`, () => {
    const { on } = workflows[source];
    assert.deepEqual(on.workflow_run, {
      workflows: [
        ...(source === UNBLOCK_CALLER ? ["On Pull Request Review"] : []),
        "PR Require Checks",
      ],
      "branches-ignore": ["gh-readonly-queue/**"],
      types: ["completed"],
    });
    assert.equal(on.workflow_run["branches-ignore"].includes("main"), false);
  });
}

test("standards uses the synced unblock caller and enables both switches", async () => {
  const config = JSON.parse(await readFile(path.join(ROOT, "automation.json"), "utf8"));
  assert.equal(config.capabilities["unblock-pull-request"].enabled, true);
  assert.equal(config.stages["pull-request-unblocking"].enabled, true);
  assert.equal(outputs[".github/workflows/on-pull-request-unblock.yml"], outputs[UNBLOCK_CALLER]);
});

test("the agent jobs stay within the operator limit and leave the trigger to the called workflow", () => {
  for (const [source, id, expectedIf] of [
    [UNBLOCK_CALLER, "unblock-pull-request", PR_UNBLOCK_IF],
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
    sources: [UNBLOCK_CALLER],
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

const gardeningSource = "components/gardening-schedule/on-gardening-schedule.yml";
const gardening = workflows[gardeningSource];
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
  assert.ok(job.uses.endsWith("/ad-hoc-agent.yml@v1"));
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

const adHocInputsOf = (inputs) => {
  const contexts = {
    inputs,
    vars: { LANES_BROKER_URL: "https://broker.example", LANES_BROKER_AUDIENCE: "broker" },
  };
  const values = Object.fromEntries(
    Object.entries(jobsOf(AD_HOC_CALLER)["run-ad-hoc-agent"].with).map(([key, value]) => [
      key,
      evaluateWorkflowValue(value, contexts),
    ]),
  );
  return { ...values, "options-json": JSON.parse(values["options-json"]) };
};

test("an ad hoc run forwards each dispatch input to its own agent input", () => {
  const inputs = {
    capability: "tidy-code",
    mode: "verify",
    hold: true,
    task_instructions: "instructions",
    issue_artifact_ref: "#12",
    exclude_paths: "docs/**",
    context_repos: '["owner/one","owner/two"]',
    context_repo_ids: "101,102",
    prefetch_urls: "https://docs.example/a\nhttps://docs.example/b",
    base_branch: "release",
  };
  const declared = workflows[AD_HOC_CALLER].on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), Object.keys(declared));
  assert.deepEqual(adHocInputsOf(inputs), {
    capability: "tidy-code",
    mode: "verify",
    "task-instructions": "instructions",
    "issue-artifact-ref": "#12",
    "exclude-paths": "docs/**",
    "base-branch": "release",
    "options-json": {
      role: "automations",
      "config-path": "automation.json",
      "broker-url": "https://broker.example",
      "broker-audience": "broker",
      "context-repos": '["owner/one","owner/two"]',
      "context-repo-ids": "101,102",
      "prefetch-urls": "https://docs.example/a\nhttps://docs.example/b",
      hold: true,
    },
  });
});

test("an ad hoc run with the declared defaults stays readonly and does not hold", () => {
  const declared = workflows[AD_HOC_CALLER].on.workflow_dispatch.inputs;
  assert.equal(declared.hold.type, "boolean");
  assert.equal(declared.hold.default, false);
  const defaults = Object.fromEntries(
    Object.entries(declared).map(([key, input]) => [key, input.default]),
  );
  for (const inputs of [defaults, {}]) {
    assert.deepEqual(adHocInputsOf(inputs), {
      capability: "custom",
      mode: "readonly",
      "task-instructions": "",
      "issue-artifact-ref": "",
      "exclude-paths": "",
      "base-branch": "main",
      "options-json": {
        role: "automations",
        "config-path": "automation.json",
        "broker-url": "https://broker.example",
        "broker-audience": "broker",
        "context-repos": "",
        "context-repo-ids": "",
        "prefetch-urls": "",
        hold: false,
      },
    });
  }
});

const previewJob = jobsOf("components/preview-deploy/on-preview-deploy.yml")["deploy-preview"];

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
