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
const OWN_REFERENCE_AT_V1 =
  /^melodic-software\/ci-workflows\/\.github\/(?:workflows|actions)\/.+@v1$/u;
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
const REVIEW_CALLER = "components/pr-review/on-pull-request-review.yml";
const AD_HOC_CALLER = "components/ad-hoc-agent/on-ad-hoc-agent.yml";
const UNBLOCK_CALLER = "components/pr-unblock/on-pull-request-unblock.yml";
const APPROVING_REVIEW_CALLER = "components/pr-review/on-pull-request-review-approving-review.yml";
const REVIEW_CALLERS = [
  REVIEW_CALLER,
  APPROVING_REVIEW_CALLER,
  ".github/workflows/on-pull-request-review.yml",
];
const REVIEW_SUBMITTED_CALLER = "components/pr-review/on-review-submitted.yml";
const REVIEW_SUBMITTED_NAME = workflows[REVIEW_SUBMITTED_CALLER].name;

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

test("callers start with no permissions, close the cache and use our own workflows and actions at @v1", () => {
  for (const { source, text, workflow } of callers) {
    assert.deepEqual(workflow.permissions, {}, source);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      assert.equal(job["cache-mode"], "none", `${source}#${id}`);
      assert.ok(job.permissions, `${source}#${id}`);
    }
    const uses = [...text.matchAll(/^\s+uses: (.*)$/gmu)].map(([, reference]) => reference);
    assert.equal(uses.length > 0, source !== REVIEW_SUBMITTED_CALLER, source);
    for (const reference of uses) {
      assert.match(reference, OWN_REFERENCE_AT_V1, source);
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

test("the workflow of a submitted review only completes, so it needs no runner", () => {
  const { name, on, jobs } = workflows[REVIEW_SUBMITTED_CALLER];
  const stem = path.posix.basename(REVIEW_SUBMITTED_CALLER, ".yml");
  assert.equal(name.toLowerCase().replaceAll(" ", "-"), stem);
  assert.deepEqual(on, { pull_request_review: { types: ["submitted", "dismissed"] } });
  const [job, ...others] = Object.values(jobs);
  assert.deepEqual(others, []);
  assert.deepEqual(job.permissions, {});
  for (const event of Object.keys(on)) {
    assert.equal(evaluateExpression(job.if, { github: { event_name: event } }), false, event);
  }
});

test("the review caller for approving reviews differs only in its trigger, its option and its input", () => {
  const expected = structuredClone(workflows[REVIEW_CALLER]);
  expected.on.workflow_run.workflows.push(REVIEW_SUBMITTED_NAME);
  const review = expected.jobs["review-pull-request"].with;
  review["options-json"] = review["options-json"].replace(
    '"approval-environment":"merge-approval",',
    '$&"approving-review":true,',
  );
  const status = expected.jobs["report-review-status"].with;
  status["approving-review"] = status["approval-environment"].replace(
    "outputs.approval-environment",
    "outputs.approving-review",
  );
  assert.deepEqual(workflows[APPROVING_REVIEW_CALLER], expected);
});

test("only the review caller for approving reviews sets the option and passes the output on", () => {
  for (const source of REVIEW_CALLERS) {
    const accepts = source === APPROVING_REVIEW_CALLER;
    const jobs = jobsOf(source);
    const json = evaluateWorkflowValue(jobs["review-pull-request"].with["options-json"], {
      inputs: {},
      vars: {},
      needs: { "resolve-review-trigger": { outputs: {} } },
    });
    assert.equal(JSON.parse(json)["approving-review"], accepts ? true : undefined, source);
    const input = jobs["report-review-status"].with["approving-review"];
    assert.equal(input !== undefined, accepts, source);
    if (!accepts) continue;
    const passedOn = (stage, output) =>
      evaluateWorkflowValue(input, {
        inputs: { stage },
        needs: { "review-pull-request": { outputs: { "approving-review": output } } },
      });
    assert.equal(passedOn(undefined, "true"), "true");
    assert.equal(passedOn("all", "true"), "true");
    assert.equal(passedOn("code-review", "true"), "");
    assert.equal(passedOn("all", undefined), "");
  }
});

test("one request for changes starts one repair, after the review workflow and not after the submitted review", () => {
  const { workflows: startedAfter } = workflows[UNBLOCK_CALLER].on.workflow_run;
  const heard = [REVIEW_SUBMITTED_CALLER, APPROVING_REVIEW_CALLER]
    .map((source) => workflows[source].name)
    .filter((name) => startedAfter.includes(name));
  assert.deepEqual(heard, ["On Pull Request Review"]);
});

test("review callers pass the resolved pull request and head to the review job", () => {
  for (const source of REVIEW_CALLERS) {
    const { on, jobs, "run-name": runName } = workflows[source];
    assert.deepEqual(
      Object.keys(on),
      ["workflow_run", "pull_request", "workflow_dispatch"],
      source,
    );
    assert.deepEqual(
      on.pull_request,
      { types: ["labeled", "unlabeled", "ready_for_review", "edited"] },
      source,
    );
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

const REVIEW_RESOLVE_IF = `\${{ !cancelled() && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.changes.base || contains(' needs-human do-not-merge ', format(' {0} ', github.event.label.name))) }}`;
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

test("every caller fits the 100-line limit that a consumer sets for workflow callers", () => {
  for (const [source, output] of Object.entries(outputs)) {
    const lines = output.trimEnd().split("\n").length;
    assert.ok(lines <= 100, `${source}: ${lines} lines`);
  }
});

test("each caller forwards exactly the secrets it needs", () => {
  const claudeSecrets = ["CLAUDE_CODE_OAUTH_TOKEN", "FALLBACK_CLAUDE_CODE_OAUTH_TOKEN"];
  const adHocSecrets = [...claudeSecrets, "CODEX_AUTH_JSON", "OPENAI_API_KEY", "GEMINI_API_KEY"];
  const secretsByJob = new Map([
    ["run-ad-hoc-agent", adHocSecrets],
    ["review-pull-request", claudeSecrets],
    ["unblock-pull-request", claudeSecrets],
    ["triage-work-item", claudeSecrets],
    ["explore", claudeSecrets],
    ["research", claudeSecrets],
    ["implement-work-item", claudeSecrets],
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
    ["analyze-telemetry", ["id-token", "issues"]],
    ["explore", ["id-token", "issues"]],
    ["implement-work-item", ["id-token"]],
    ["maintenance-delete-evidence", ["actions"]],
    ["pr-check-contract", ["pull-requests"]],
    ["report-review-status", ["id-token"]],
    ["recover-red-main", ["id-token", "issues", "pull-requests"]],
    ["research", ["id-token", "issues"]],
    ["review-pull-request", ["id-token", "issues", "pull-requests"]],
    ["run-ad-hoc-agent", ["id-token", "issues"]],
    ["triage-work-item", ["id-token", "issues"]],
    ["unblock-pull-request", ["id-token"]],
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
    "maintenance-scan-secrets-and-code",
    "pr-check-contract",
    "relay-review",
  ]);
  const laneStarts = callerJobs.filter(({ id, job }) => !job.needs && !jobsOutsideLanes.has(id));
  assert.ok(laneStarts.length > 0);
  for (const { source, id, job } of laneStarts) {
    if (id === "verify-trigger" && job.with?.["run-when-disabled"] === false) {
      assert.equal(job.uses, `${CI_WORKFLOWS}/workflows/verify-trigger.yml@v1`, source);
      continue;
    }
    if (id === "maintenance-delete-evidence") {
      assert.equal(
        job.uses,
        `${CI_WORKFLOWS}/workflows/maintenance-delete-evidence.yml@v1`,
        source,
      );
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

test("evidence is deleted only on the schedule or when a person switches the dry run off, and only from main", () => {
  const jobs = callerJobs.filter(({ id }) => id === "maintenance-delete-evidence");
  assert.ok(jobs.length > 0);
  for (const { source, job } of jobs) {
    assert.equal(job.if, `\${{ github.ref == 'refs/heads/main' }}`, source);
    const isDryRun = (event, inputs) =>
      evaluateWorkflowValue(job.with["dry-run"], { github: { event_name: event }, inputs });
    assert.equal(isDryRun("schedule", {}), false, source);
    assert.equal(isDryRun("workflow_dispatch", { "dry-run": true }), true, source);
    assert.equal(isDryRun("workflow_dispatch", { "dry-run": false }), false, source);
    assert.equal(workflows[source].on.workflow_dispatch.inputs["dry-run"].default, true, source);
  }
});

test("a caller refuses the triggers it cannot trust", () => {
  const onDefaultBranch =
    "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)";
  const implementLabel = "github.event.label.name == 'run:implement'";
  const runSucceeded = "github.event.workflow_run.conclusion == 'success'";
  const guardsByJob = {
    [`${AD_HOC_CALLER}#run-ad-hoc-agent`]: [onDefaultBranch],
    "components/command-label/on-command-label.yml#verify-trigger": [
      "github.event.sender.type != 'Bot'",
    ],
    "components/work-implement/on-work-implement.yml#implement-work-item": [implementLabel],
    "components/work-implement/on-work-implement.yml#verify-trigger": [
      implementLabel,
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

test("every long call is drawn as one box and keeps its job names", () => {
  const longCalls = [
    "ad-hoc-agent",
    "explore",
    "implement-work-item",
    "pr-review-report-status",
    "recover-red-main",
    "research",
    "review-pull-request",
    "triage-work-item",
    "unblock-pull-request",
  ];
  const calledBy = ({ uses }) => /workflows\/([^/]+)\.yml@/u.exec(uses ?? "")?.[1];
  const drawnAsOneBox = callerJobs.filter(({ job }) => job.strategy !== undefined);
  assert.deepEqual(new Set(drawnAsOneBox.map(({ job }) => calledBy(job))), new Set(longCalls));
  for (const { id, job, source } of callerJobs) {
    if (longCalls.includes(calledBy(job))) {
      assert.deepEqual(job.strategy, { matrix: { group: [""] } }, `${source} ${id}`);
      assert.doesNotMatch(job.name, /matrix\./u);
    }
  }
});

test("every review caller reports a review, and a status that is due without one", () => {
  const reporting = callerJobs.filter(({ id }) => id === "report-review-status");
  assert.deepEqual(
    reporting.map(({ source }) => source),
    REVIEW_CALLERS,
  );
  const starts = (outcome, reportStatus) =>
    evaluateWorkflowValue(reporting[0].job.if, {
      cancelled: () => false,
      needs: {
        "resolve-review-trigger": { outputs: { "report-status": reportStatus } },
        "review-pull-request": { outputs: { "pipeline-outcome": outcome } },
      },
    });
  assert.equal(starts("pass", "false"), true);
  assert.equal(starts("", "true"), true);
  assert.equal(starts("", "false"), false);
  assert.equal(starts("", ""), false);
});

for (const source of [...REVIEW_CALLERS, UNBLOCK_CALLER]) {
  test(`${source} hears every completed run, also on main and in the merge queue`, () => {
    const { on } = workflows[source];
    assert.deepEqual(on.workflow_run, {
      workflows: [
        ...(source === UNBLOCK_CALLER ? ["On Pull Request Review"] : []),
        "PR Require Checks",
        ...(source === APPROVING_REVIEW_CALLER ? [REVIEW_SUBMITTED_NAME] : []),
      ],
      types: ["completed"],
    });
  });
}

test("standards uses the synced automation callers", () => {
  for (const name of ["command-label", "issue-triage"]) {
    const template = outputs[`components/${name}/on-${name}.yml`];
    assert.equal(outputs[`.github/workflows/on-${name}.yml`], template);
  }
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
    sources: ["components/red-main-recovery/on-red-main-recovery.yml"],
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

test("the run name of an ad hoc run starts with the task title and ends with the mode", () => {
  const nameOf = (inputs) =>
    workflows[AD_HOC_CALLER]["run-name"].replace(/\$\{\{.+?\}\}/gu, (expression) =>
      evaluateWorkflowValue(expression, { inputs }),
    );
  assert.equal(
    nameOf({ task_title: "Find all dead links", mode: "verify" }),
    "Find all dead links [mode=verify]",
  );
  assert.equal(nameOf({ task_title: "", mode: "" }), "On Ad Hoc Agent [mode=readonly]");
});

test("an ad hoc run forwards each dispatch input but the title to its own agent input", () => {
  const inputs = {
    capability: "tidy-code",
    mode: "verify",
    hold: true,
    task_instructions: "instructions",
    issue_artifact_ref: "#12",
    closes_issue: "#7",
    exclude_paths: "docs/**",
    context_repos: '["owner/one","owner/two"]',
    context_repo_ids: "101,102",
    prefetch_urls: "https://docs.example/a\nhttps://docs.example/b",
    base_branch: "release",
  };
  const { task_title: _title, ...forwarded } = workflows[AD_HOC_CALLER].on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), Object.keys(forwarded));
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
      "closes-issue": "#7",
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
        "closes-issue": "",
      },
    });
  }
});

test("triage starts each investigation by its own result and both by the result for all", () => {
  const jobs = jobsOf("components/issue-triage/on-issue-triage.yml");
  const startedBy = (result) =>
    ["explore", "research"].filter((id) =>
      jobs[id].if.includes(`outputs.investigation-command == '${result}'`),
    );
  assert.deepEqual(startedBy("needs-exploration"), ["explore"]);
  assert.deepEqual(startedBy("needs-research"), ["research"]);
  assert.deepEqual(startedBy("all"), ["explore", "research"]);
});

test("a closed issue starts the next item of the queue and never the closed one", () => {
  assert.deepEqual(workflows[WORK_IMPLEMENT_CALLER].on.issues, { types: ["labeled", "closed"] });
  const { "verify-trigger": verify, "implement-work-item": implement } = jobsOf(
    "components/work-implement/on-work-implement.yml",
  );
  const startOf = (name, event, inputs = {}) => {
    const contexts = {
      inputs,
      vars: {},
      github: { event_name: name, event },
      needs: { "verify-trigger": { outputs: { proceed: "true" } } },
    };
    const trusted = evaluateWorkflowValue(verify.with["options-json"], contexts);
    return {
      starts: Boolean(evaluateExpression(implement.if, contexts)),
      issue: evaluateWorkflowValue(implement.with["issue-number"], contexts),
      group: evaluateGroup(implement.concurrency.group, contexts),
      bots: JSON.parse(trusted)["bot-sender-ids"],
    };
  };
  const issue = { number: 7 };
  const person = { login: "maintainer", id: 1 };
  const lanesApp = { login: "melodic-automation-lanes[bot]", id: 2 };
  const syncApp = { login: "melodic-standards-sync[bot]", id: 4 };
  const otherApp = { login: "other[bot]", id: 3 };
  const queue = { starts: true, issue: "", group: "on-work-implement-allocate", bots: "" };
  const item = { starts: true, issue: "7", group: "on-work-implement-7", bots: "" };
  const closed = { action: "closed", issue };
  const labeled = { action: "labeled", issue, label: { name: "run:implement" } };

  assert.deepEqual(startOf("issues", { ...closed, sender: person }), queue);
  const listedFor = (event) => startOf("issues", event).bots;
  assert.equal(listedFor({ ...closed, sender: lanesApp }), "2");
  assert.equal(listedFor({ ...labeled, sender: lanesApp }), "");
  assert.equal(listedFor({ ...closed, sender: syncApp }), "");
  assert.equal(listedFor({ ...closed, sender: otherApp }), "");
  assert.deepEqual(startOf("issues", { ...labeled, sender: person }), item);
  assert.equal(startOf("issues", { ...labeled, label: { name: "bug" } }).starts, false);
  assert.deepEqual(startOf("workflow_run", { action: "completed" }), queue);
  assert.deepEqual(startOf("workflow_dispatch", {}, { "issue-number": "7" }), item);
});

test("a repair that follows a check started by hand counts as an automatic start", () => {
  const options = jobsOf(UNBLOCK_CALLER)["unblock-pull-request"].with["options-json"];
  const triggerEvent = /toJSON\((github\.event\.workflow_run\.event != [^)]+)\)/u.exec(options)[1];
  const eventOf = (name, checkStartedBy) => {
    const event = checkStartedBy ? { workflow_run: { event: checkStartedBy } } : {};
    return evaluateExpression(triggerEvent, { github: { event_name: name, event } });
  };
  assert.equal(eventOf("workflow_run", "pull_request"), "pull_request");
  assert.equal(eventOf("workflow_run", "workflow_dispatch"), "workflow_run");
  assert.equal(eventOf("workflow_dispatch"), "workflow_dispatch");
});

const WORK_IMPLEMENT_CALLER = "components/work-implement/on-work-implement.yml";

for (const source of [
  WORK_IMPLEMENT_CALLER,
  "components/red-main-recovery/on-red-main-recovery.yml",
]) {
  test(`${source} starts after a finished check only for PR Require Checks runs on main`, () => {
    assert.deepEqual(workflows[source].on.workflow_run, {
      workflows: ["PR Require Checks"],
      branches: ["main"],
      types: ["completed"],
    });
  });
}

test("an implementation without an issue number waits in the allocation group, one with a number in the group of its issue", () => {
  const { group } = jobsOf(WORK_IMPLEMENT_CALLER)["implement-work-item"].concurrency;
  const groupFor = (event, inputs = {}) => evaluateGroup(group, { github: { event }, inputs });
  assert.equal(groupFor({}, { "issue-number": "" }), "on-work-implement-allocate");
  assert.equal(groupFor({ workflow_run: {} }), "on-work-implement-allocate");
  assert.equal(groupFor({ issue: { number: 7 } }), "on-work-implement-7");
  assert.equal(groupFor({}, { "issue-number": "12" }), "on-work-implement-12");
});

test("a start for an issue never cancels one that waits, and starts without a number are merged", () => {
  const { queue } = jobsOf(WORK_IMPLEMENT_CALLER)["implement-work-item"].concurrency;
  const queueFor = (event, inputs = {}) => evaluateGroup(queue, { github: { event }, inputs });
  assert.equal(queueFor({ issue: { number: 7 } }), "max");
  assert.equal(queueFor({}, { "issue-number": "12" }), "max");
  assert.equal(queueFor({}, { "issue-number": "" }), "single");
  assert.equal(queueFor({ action: "closed", issue: { number: 7 } }), "single");
  assert.equal(queueFor({ workflow_run: {} }), "single");
});

test("an implementation starts only when verify-trigger answers that it may proceed", () => {
  const condition = jobsOf(WORK_IMPLEMENT_CALLER)["implement-work-item"].if;
  const startsAfter = (proceed) =>
    evaluateExpression(condition, {
      github: { event_name: "issues", event: { label: { name: "run:implement" } } },
      needs: { "verify-trigger": { outputs: { proceed } } },
    });
  assert.equal(startsAfter("true"), true);
  assert.equal(startsAfter("false"), false);
});

test("the implement caller names run:implement as the app label and passes the labeled issue on", () => {
  const jobs = jobsOf(WORK_IMPLEMENT_CALLER);
  const options = evaluateWorkflowValue(jobs["verify-trigger"].with["options-json"], {
    github: { event: { action: "labeled" } },
  });
  assert.equal(JSON.parse(options)["app-label"], "run:implement");
  const issueNumber = evaluateWorkflowValue(jobs["implement-work-item"].with["issue-number"], {
    github: { event: { issue: { number: 7 } } },
    inputs: {},
  });
  assert.equal(issueNumber, "7");
});

test("triage starts no investigation when it says that none should be invoked", () => {
  const jobs = jobsOf("components/issue-triage/on-issue-triage.yml");
  for (const id of ["explore", "research"]) {
    const startsAfter = (invoke) =>
      evaluateExpression(jobs[id].if, {
        cancelled: () => false,
        needs: {
          "triage-work-item": {
            outputs: { "should-invoke-investigation": invoke, "investigation-command": "all" },
          },
        },
      });
    assert.equal(startsAfter("true"), true, id);
    assert.equal(startsAfter("false"), false, id);
  }
});

test("a command label starts no investigation that verify-trigger refused", () => {
  const jobs = jobsOf("components/command-label/on-command-label.yml");
  for (const [id, name] of [
    ["explore", "needs-exploration"],
    ["research", "needs-research"],
  ]) {
    const startsAfter = (proceed) =>
      evaluateExpression(jobs[id].if, {
        github: { event: { label: { name } } },
        inputs: {},
        needs: { "verify-trigger": { outputs: { proceed } } },
      });
    assert.equal(startsAfter("true"), true, id);
    assert.equal(startsAfter("false"), false, id);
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
