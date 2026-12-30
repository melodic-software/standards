import assert from "node:assert/strict";
import { test } from "node:test";

import { parse } from "yaml";

import { evaluateWorkflowIfComplexity } from "../components/policy-ratchets/lib/workflow-scanners.mjs";
import { renderAllCallers } from "./render-workflow-callers.mjs";
import { compileExpression, formatExpression } from "./workflow-expression.mjs";

const MAX_CONDITION_OPERATORS = 4;
const SWITCHES = ["vars.AUTOMATION_LANES_ENABLED", "vars.AUTOMATION_LANES_REPO_ENABLED"];
const BOTH_SWITCHES_ON = SWITCHES.map((name) => `${name} == 'true'`).join(" && ");
const VERIFY_TRIGGER = "verify-trigger";
const RUN_WHEN_DISABLED = "run-when-disabled";
const WORKFLOWS_THAT_TEST_THE_SWITCHES = [
  "admit-work-items.yml",
  "pr-review-resolve-trigger.yml",
  "unblock-pull-request.yml",
  "verify-trigger.yml",
];

const FROM_DEFAULT_BRANCH_BY_HAND = `github.event_name == 'workflow_dispatch' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) && ${BOTH_SWITCHES_ON}`;
const PUBLIC_OR_INCLUDED_COMPUTE =
  "(github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec')";

const CONDITIONS_WITH_SWITCHES = [
  {
    sources: [
      "components/pr-review/on-pull-request-review.yml",
      "components/pr-review/on-pull-request-review-status.yml",
      "components/pr-review/on-pull-request-review-version-bump.yml",
      ".github/workflows/on-pull-request-review.yml",
    ],
    conditions: {
      "resolve-review-trigger": `!cancelled() && ${BOTH_SWITCHES_ON} && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.label.name == 'needs-human' || github.event.label.name == 'do-not-merge')`,
    },
  },
  {
    sources: ["components/pr-unblock/on-pull-request-unblock.yml"],
    conditions: {
      [VERIFY_TRIGGER]: FROM_DEFAULT_BRANCH_BY_HAND,
      "unblock-pull-request": `!cancelled() && ${BOTH_SWITCHES_ON} && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'failure') && ${PUBLIC_OR_INCLUDED_COMPUTE}`,
    },
  },
  {
    sources: [
      "components/work-admission/on-work-admission.yml",
      ".github/workflows/on-work-admission.yml",
    ],
    conditions: {
      [VERIFY_TRIGGER]: FROM_DEFAULT_BRANCH_BY_HAND,
      "admit-work-items": `!cancelled() && ${BOTH_SWITCHES_ON} && (github.event_name == 'schedule' || needs.verify-trigger.outputs.proceed == 'true')`,
      "admit-work-items-reactive": `${BOTH_SWITCHES_ON} && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_repository.full_name == github.repository && contains(' issues push schedule workflow_dispatch ', format(' {0} ', github.event.workflow_run.event)) && ${PUBLIC_OR_INCLUDED_COMPUTE}`,
    },
  },
  {
    sources: [
      "components/command-label/on-command-label.yml",
      ".github/workflows/on-command-label.yml",
    ],
    conditions: {
      [VERIFY_TRIGGER]: `${BOTH_SWITCHES_ON} && github.event.sender.type != 'Bot' && (github.event_name != 'issues' || github.event.label.name == 'needs-exploration' || github.event.label.name == 'needs-research')`,
    },
  },
  {
    sources: [
      "components/work-implement/on-work-implement.yml",
      ".github/workflows/on-work-implement.yml",
    ],
    conditions: {
      [VERIFY_TRIGGER]: `${BOTH_SWITCHES_ON} && (github.event_name == 'workflow_dispatch' || github.event.issue_field_value.option.name == 'agent-ready' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event != 'pull_request'))`,
    },
  },
  {
    sources: [
      "components/red-main-recovery/on-red-main-recovery.yml",
      "components/telemetry-schedule/on-telemetry-schedule.yml",
    ],
    conditions: { [VERIFY_TRIGGER]: FROM_DEFAULT_BRANCH_BY_HAND },
  },
];

const ABSENT = "";
const OTHER = "other";
const SWITCH_VALUES = [ABSENT, "true", "false"];
const POSSIBLE_VALUES = {
  "cancelled()": [false, true],
  "github.event.action": [ABSENT, "labeled", "unlabeled", "ready_for_review"],
  "github.event.issue_field_value.option.name": [ABSENT, "agent-ready", OTHER],
  "github.event.label.name": [
    ABSENT,
    "needs-human",
    "do-not-merge",
    "needs-exploration",
    "needs-research",
    OTHER,
  ],
  "github.event.repository.default_branch": ["main"],
  "github.event.repository.private": [true, false],
  "github.event.sender.type": [ABSENT, "User", "Bot"],
  "github.event.workflow_run.conclusion": [ABSENT, "success", "failure", OTHER],
  "github.event.workflow_run.event": [
    ABSENT,
    "issues",
    "pull_request",
    "push",
    "schedule",
    "workflow_dispatch",
    OTHER,
  ],
  "github.event.workflow_run.head_repository.full_name": [ABSENT, "owner/repo", "fork/repo"],
  "github.event_name": ["issues", "pull_request", "schedule", "workflow_dispatch", "workflow_run"],
  "github.ref": ["refs/heads/main", "refs/heads/other"],
  "github.repository": ["owner/repo"],
  "needs.verify-trigger.outputs.proceed": [ABSENT, "true", "false"],
  "vars.AUTOMATION_LANES_ENABLED": SWITCH_VALUES,
  "vars.AUTOMATION_LANES_REPO_ENABLED": SWITCH_VALUES,
  "vars.CI_BUDGET_ACTIVE_TIER": [ABSENT, "tier-0-ghec", OTHER],
};
const INPUT = /\b(?:github|needs|vars)(?:\.[\w-]+)+|cancelled\(\)/gu;
const COMPARED_WITH = /((?:github|needs|vars)(?:\.[\w-]+)+) [!=]= '([^']*)'/gu;
const CONTEXT_NAMES = ["github", "needs", "vars", "cancelled", "contains", "format"];

const callers = Object.entries(renderAllCallers()).map(([source, text]) => ({
  source,
  text,
  jobs: parse(text).jobs,
}));
const jobsOf = (wanted) => callers.find(({ source }) => source === wanted).jobs;

const inputsOf = (...conditions) => [...new Set(conditions.join(" ").match(INPUT))];

const everyCombination = (inputs) =>
  inputs.reduce(
    (rows, input) => {
      assert.ok(POSSIBLE_VALUES[input], `add the possible values of ${input} to this test`);
      return rows.flatMap((row) =>
        POSSIBLE_VALUES[input].map((value) => ({ ...row, [input]: value })),
      );
    },
    [{}],
  );

const contextsOf = ({ "cancelled()": isCancelled, ...row }) => {
  const contexts = {
    github: {},
    needs: {},
    vars: {},
    cancelled: () => isCancelled,
    contains: (text, part) => text.includes(part),
    format: formatExpression,
  };
  for (const [input, value] of Object.entries(row)) {
    const keys = input.split(".");
    const last = keys.pop();
    const parent = keys.reduce((object, key) => {
      object[key] ??= {};
      return object[key];
    }, contexts);
    parent[last] = value;
  }
  return contexts;
};

for (const { sources, conditions } of CONDITIONS_WITH_SWITCHES) {
  for (const source of sources) {
    for (const [id, withSwitches] of Object.entries(conditions)) {
      test(`${source}: ${id} starts for the same inputs now that the called workflow tests the lane switches`, () => {
        const job = jobsOf(source)[id];
        const calledWorkflow = job.uses.split("@")[0].split("/").at(-1);
        assert.ok(WORKFLOWS_THAT_TEST_THE_SWITCHES.includes(calledWorkflow), calledWorkflow);

        const startedBefore = compileExpression(withSwitches, CONTEXT_NAMES);
        const callsNow = compileExpression(job.if, CONTEXT_NAMES);
        const calledWorkflowStarts = compileExpression(BOTH_SWITCHES_ON, CONTEXT_NAMES);
        const rows = everyCombination(inputsOf(withSwitches, job.if));
        const started = rows.filter((row) => {
          const contexts = contextsOf(row);
          const startsNow = callsNow(contexts) && calledWorkflowStarts(contexts);
          assert.equal(startsNow, startedBefore(contexts), JSON.stringify(row));
          return startsNow;
        });
        assert.ok(started.length > 0 && started.length < rows.length);
      });
    }
  }
}

test("the possible values cover every text that a condition compares an input with", () => {
  const conditions = CONDITIONS_WITH_SWITCHES.flatMap(({ sources, conditions: byJob }) =>
    Object.entries(byJob).flatMap(([id, withSwitches]) => [
      withSwitches,
      ...sources.map((source) => jobsOf(source)[id].if),
    ]),
  );
  for (const [, input, text] of conditions.join("\n").matchAll(COMPARED_WITH)) {
    assert.ok(POSSIBLE_VALUES[input].includes(text), `add '${text}' to the values of ${input}`);
  }
});

test("callers of verify-trigger.yml delegate lane switches unless they test both themselves", () => {
  for (const { source, jobs } of callers.filter((caller) => caller.jobs[VERIFY_TRIGGER])) {
    const { if: condition, with: inputs } = jobs[VERIFY_TRIGGER];
    const testsBothSwitches = SWITCHES.every((name) => condition.includes(`${name} == 'true'`));
    assert.equal(inputs?.[RUN_WHEN_DISABLED], testsBothSwitches ? undefined : false, source);
  }
});

test("no caller has a condition with more than four operators", () => {
  const files = callers.map(({ source, text }) => ({
    path: `.github/workflows/${source.replaceAll("/", "-")}`,
    content: text,
  }));
  assert.deepEqual(evaluateWorkflowIfComplexity(files, MAX_CONDITION_OPERATORS), []);
});
