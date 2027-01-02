#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CANARY_TAG_REF,
  CI_WORKFLOWS_REPOSITORY,
} from "../components/github-actions-conventions/first-party-refs.mjs";
import { HOLD_LABELS } from "./caller-labels.mjs";
import { ONE_BOX_CALL } from "./one-box-call.mjs";
import {
  renderCommandLabel,
  renderIssueTriage,
  renderWorkImplement,
} from "./render-lane-callers.mjs";
import { renderAdHocAgent } from "./render-opt-in-callers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");
export const DEFAULT_BRANCH = "main";
export const GATE_NAME = "PR Require Checks";
const REVIEW_NAME = "On Pull Request Review";
const REVIEW_SUBMITTED_NAME = "On Review Submitted";

const LIGHT_RUNNER = `\${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`;
const HOSTED_LIGHT_RUNNER = `\${{ vars.RUNNER_ROLE_HOSTED_LIGHT || 'ubuntu-slim' }}`;

function ciUses(relativePath) {
  return `${CI_WORKFLOWS_REPOSITORY}/${relativePath}@${CANARY_TAG_REF}`;
}

const LANES_ENABLED = `\${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}`;
const IS_REFUSED_MANUAL_RUN = `\${{ (github.event_name == 'workflow_dispatch') != (needs.verify-trigger.outputs.proceed == 'true') }}`;
const VERIFY_PROCEED = `\${{ needs.verify-trigger.outputs.proceed || 'false' }}`;

const VERIFY_TRIGGER_JOB = `  verify-trigger:
    name: Verify Trigger
    if: >-
      github.event_name == 'workflow_dispatch'
      && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
    permissions:
      actions: read
      contents: read
      issues: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      run-when-disabled: false`;

function renderSecurityScan() {
  return `name: Maintenance Scan Secrets And Code

on:
  schedule:
    - cron: "37 8 * * 0"
  workflow_dispatch:

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false

jobs:
  maintenance-scan-secrets-and-code:
    name: Secrets And Code
    permissions:
      contents: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/maintenance-scan-secrets-and-code.yml")}
`;
}

export const DELETE_EVIDENCE_START_MINUTES = {
  ".github": 3,
  "agent-prompts": 10,
  "automation-console": 17,
  "claude-code-account-rotation": 24,
  "gh-preflight": 31,
  "pr-pipeline-sandbox": 38,
  tools: 59,
};

export const OWN_DELETE_EVIDENCE_START_MINUTE = 45;

export const deleteEvidenceSource = (repository) =>
  `components/delete-evidence/targets/${repository.replace(/^\./u, "")}.yml`;

function renderDeleteEvidence(minute) {
  return `name: Maintenance Delete Evidence

on:
  schedule:
    - cron: "${minute} 4 * * *"
  workflow_dispatch:
    inputs:
      dry-run:
        description: Report what would be deleted and delete nothing.
        type: boolean
        default: true

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false

jobs:
  maintenance-delete-evidence:
    name: Evidence
    if: \${{ github.ref == 'refs/heads/${DEFAULT_BRANCH}' }}
    permissions:
      actions: write
      contents: read
      pull-requests: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/maintenance-delete-evidence.yml")}
    with:
      dry-run: \${{ github.event_name != 'schedule' && inputs.dry-run }}
`;
}

function renderPrCheckContract(runner) {
  return `name: PR Check Contract

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, edited, labeled, unlabeled]
  merge_group:
    types: [checks_requested]

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: false

jobs:
  pr-check-contract:
    name: PR Check Contract
    runs-on: ${runner}
    timeout-minutes: 5
    cache-mode: none
    permissions:
      contents: read
      pull-requests: write
    steps:
      - name: Check pull-request contract
        uses: ${ciUses(".github/actions/pr-require-checks/check-pr-contract")}
`;
}

function renderPrUnblock() {
  return `name: On Pull Request Unblock

on:
  workflow_run:
    workflows: [${REVIEW_NAME}, ${GATE_NAME}]
    types: [completed]
  workflow_dispatch:
    inputs:
      pr-number:
        description: Positive integer pull request number to unblock.
        required: true
        type: string

permissions: {}

jobs:
${VERIFY_TRIGGER_JOB}

  unblock-pull-request:
    name: Unblock${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'failure')
      && (github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec') }}
    concurrency:
      group: \${{ github.workflow }}-\${{ inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number || github.run_id }}-refused-${IS_REFUSED_MANUAL_RUN}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      pull-requests: read
    uses: ${ciUses(".github/workflows/unblock-pull-request.yml")}
    with:
      verify-proceed: ${VERIFY_PROCEED}
      pr-number: \${{ format('{0}', inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number) }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"trigger-event":{3},"failed-run-id":{4},"failed-head-sha":{5},"budget-tier":{6}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || ''), toJSON(github.event.workflow_run.event != 'workflow_dispatch' && github.event.workflow_run.event || github.event_name), toJSON(format('{0}', github.event.workflow_run.id || '')), toJSON(github.event.workflow_run.head_sha || ''), toJSON(vars.CI_BUDGET_ACTIVE_TIER || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

const RESOLVE_JOB = `  resolve-review-trigger:
    name: Resolve Review Trigger
    if: >-
      \${{ !cancelled()
      && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.changes.base || contains(' ${HOLD_LABELS.join(" ")} ', format(' {0} ', github.event.label.name))) }}
    permissions:
      actions: read
      pull-requests: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/pr-review-resolve-trigger.yml")}
    with:
      pr-number: \${{ inputs['pr-number'] }}
      head-sha: \${{ inputs['head-sha'] }}
      require-checks-for-ready: "true"`;

const ALL_STAGES_REVIEWED = "(inputs.stage || 'all') == 'all'";

const APPROVING_REVIEW_INPUT = `
      approving-review: \${{ ${ALL_STAGES_REVIEWED} && needs.review-pull-request.outputs.approving-review || '' }}`;

const renderReportStatusJob = (acceptsApprovingReview) => `
  report-review-status:
    name: Review Status${ONE_BOX_CALL}
    needs: [resolve-review-trigger, review-pull-request]
    if: >-
      \${{ !cancelled()
      && (needs.review-pull-request.outputs.pipeline-outcome != ''
      || needs.resolve-review-trigger.outputs.report-status == 'true') }}
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      pull-requests: read
      statuses: read
    uses: ${ciUses(".github/workflows/pr-review-report-status.yml")}
    with:
      review-outcome: \${{ ${ALL_STAGES_REVIEWED} && needs.review-pull-request.outputs.pipeline-outcome || '' }}
      approval-environment: \${{ ${ALL_STAGES_REVIEWED} && needs.review-pull-request.outputs.approval-environment || '' }}${acceptsApprovingReview ? APPROVING_REVIEW_INPUT : ""}
      needs-approval: \${{ needs.review-pull-request.outputs.needs-approval || '' }}
      merge-after-approval: \${{ needs.review-pull-request.outputs.merge-after-approval || 'false' }}
      head-sha: \${{ needs.resolve-review-trigger.outputs.head-sha }}
`;

function renderReviewSubmitted() {
  return `name: ${REVIEW_SUBMITTED_NAME}

on:
  pull_request_review:
    types: [submitted, dismissed]

permissions: {}

jobs:
  relay-review:
    name: Relay Review
    if: github.event_name == 'workflow_dispatch'
    runs-on: ${LIGHT_RUNNER}
    timeout-minutes: 1
    cache-mode: none
    permissions: {}
    steps:
      - name: Never runs
        run: exit 0
`;
}

function renderPrReview({ acceptsApprovingReview = false } = {}) {
  const startedAfter = [GATE_NAME, ...(acceptsApprovingReview ? [REVIEW_SUBMITTED_NAME] : [])];
  return `name: ${REVIEW_NAME}
run-name: \${{ github.event.workflow_run.actor.login == 'dependabot[bot]' && 'Dependabot' || 'PR' }} review \${{ github.event.workflow_run.head_sha || github.event.pull_request.head.sha || github.event.pull_request.number || inputs['pr-number'] }}

on:
  workflow_run:
    workflows: [${startedAfter.join(", ")}]
    types: [completed]
  pull_request:
    types: [labeled, unlabeled, ready_for_review, edited]
  workflow_dispatch:
    inputs:
      pr-number:
        description: Positive integer pull request number to review.
        required: true
        type: string
      head-sha:
        description: Optional 40-hex commit SHA under review; defaults to current PR head.
        required: false
        type: string
        default: ""
      stage:
        description: Review stage selector (all, code-review, security-review, spec-verify).
        required: false
        type: choice
        options: [all, code-review, security-review, spec-verify]
        default: all

permissions: {}

jobs:
${RESOLVE_JOB}

  review-pull-request:
    name: Review Pull Request${ONE_BOX_CALL}
    needs: [resolve-review-trigger]
    concurrency:
      group: \${{ github.workflow }}-\${{ needs.resolve-review-trigger.outputs.pr-number || github.event.pull_request.number || github.run_id }}
      cancel-in-progress: true
    if: \${{ !cancelled() && needs.resolve-review-trigger.outputs.proceed == 'true' }}
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      issues: write
      pull-requests: write
      statuses: read
    uses: ${ciUses(".github/workflows/review-pull-request.yml")}
    with:
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      head-sha: \${{ needs.resolve-review-trigger.outputs.head-sha }}
      options-json: \${{ format('{{"stage":{0},"role":"reviews","config-path":"automation.json","approval-environment":"merge-approval",${acceptsApprovingReview ? '"approving-review":true,' : ""}"broker-url":{1},"broker-audience":{2},"traceparent":{3}}}', toJSON(inputs.stage || 'all'), toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.resolve-review-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
${renderReportStatusJob(acceptsApprovingReview)}`;
}

function renderTelemetrySchedule() {
  return `name: On Telemetry Schedule

on:
  schedule:
    - cron: "13 5 * * 1"
  workflow_dispatch:
    inputs:
      lookback-days:
        description: Positive integer lookback window in days (1 to 90).
        required: false
        type: string
        default: "14"

permissions: {}

jobs:
${VERIFY_TRIGGER_JOB}

  analyze-telemetry:
    name: Telemetry
    needs: [verify-trigger]
    if: ${LANES_ENABLED}
    concurrency:
      group: \${{ github.workflow }}-refused-${IS_REFUSED_MANUAL_RUN}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      actions: read
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/analyze-telemetry.yml")}
    with:
      verify-proceed: ${VERIFY_PROCEED}
      lookback-days: \${{ inputs['lookback-days'] || '14' }}
      config-path: automation.json
      broker-url: \${{ vars.LANES_BROKER_URL }}
      broker-audience: \${{ vars.LANES_BROKER_AUDIENCE }}
      traceparent: \${{ needs.verify-trigger.outputs.traceparent }}
`;
}

function renderRedMainRecovery() {
  return `name: On Red Main Recovery

on:
  workflow_run:
    workflows: [${GATE_NAME}]
    branches: [${DEFAULT_BRANCH}]
    types: [completed]
  workflow_dispatch:
    inputs:
      run-id:
        description: Optional workflow run ID to attribute.
        required: false
        type: string
        default: ""
      head-sha:
        description: Optional 40-hex commit SHA on default branch.
        required: false
        type: string
        default: ""
      workflow-name:
        description: Workflow name associated with the default-branch run.
        required: false
        type: string
        default: ${GATE_NAME}
      close-cleared:
        description: Close open demotion issues when the default branch is green.
        required: false
        type: boolean
        default: false

permissions: {}

jobs:
${VERIFY_TRIGGER_JOB}

  recover-red-main:
    name: Recover${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion != 'success') }}
    concurrency:
      group: \${{ github.workflow }}-\${{ github.event.workflow_run.event != 'schedule' && github.event.workflow_run.event || 'push' }}-refused-${IS_REFUSED_MANUAL_RUN}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/recover-red-main.yml")}
    with:
      verify-proceed: ${VERIFY_PROCEED}
      run-id: \${{ format('{0}', inputs['run-id'] || github.event.workflow_run.id || '') }}
      head-sha: \${{ inputs['head-sha'] || github.event.workflow_run.head_sha || '' }}
      workflow-name: \${{ inputs['workflow-name'] || github.event.workflow_run.name || '${GATE_NAME}' }}
      close-cleared: \${{ inputs['close-cleared'] || false }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"branch":{3}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || ''), toJSON(github.event.repository.default_branch)) }}
`;
}

export function renderAllCallers() {
  const adHocAgent = renderAdHocAgent(ciUses);
  const prCheckContract = renderPrCheckContract(LIGHT_RUNNER);
  const prUnblock = renderPrUnblock();
  const commandLabel = renderCommandLabel(ciUses);
  const issueTriage = renderIssueTriage(ciUses);
  const prReview = renderPrReview();
  const workImplement = renderWorkImplement(ciUses);
  return {
    "components/ad-hoc-agent/on-ad-hoc-agent.yml": adHocAgent,
    ".github/workflows/on-ad-hoc-agent.yml": adHocAgent,
    "components/command-label/on-command-label.yml": commandLabel,
    ".github/workflows/on-command-label.yml": commandLabel,
    "components/issue-triage/on-issue-triage.yml": issueTriage,
    ".github/workflows/on-issue-triage.yml": issueTriage,
    ".github/workflows/maintenance-delete-evidence.yml": renderDeleteEvidence(
      OWN_DELETE_EVIDENCE_START_MINUTE,
    ),
    "components/pr-check-contract/pr-check-contract.yml": prCheckContract,
    "components/pr-check-contract/pr-check-contract-hosted.yml":
      renderPrCheckContract(HOSTED_LIGHT_RUNNER),
    ".github/workflows/pr-check-contract.yml": prCheckContract,
    "components/pr-review/on-pull-request-review.yml": prReview,
    "components/pr-review/on-pull-request-review-approving-review.yml": renderPrReview({
      acceptsApprovingReview: true,
    }),
    "components/pr-review/on-review-submitted.yml": renderReviewSubmitted(),
    ".github/workflows/on-pull-request-review.yml": prReview,
    "components/pr-unblock/on-pull-request-unblock.yml": prUnblock,
    "components/red-main-recovery/on-red-main-recovery.yml": renderRedMainRecovery(),
    "components/security-scan/maintenance-scan-secrets-and-code.yml": renderSecurityScan(),
    "components/telemetry-schedule/on-telemetry-schedule.yml": renderTelemetrySchedule(),
    "components/work-implement/on-work-implement.yml": workImplement,
    ...Object.fromEntries(
      Object.entries(DELETE_EVIDENCE_START_MINUTES).map(([repository, minute]) => [
        deleteEvidenceSource(repository),
        renderDeleteEvidence(minute),
      ]),
    ),
  };
}

export async function diffCallers(expected, root = ROOT) {
  const drift = [];
  for (const [relative, text] of Object.entries(expected)) {
    let committed;
    try {
      committed = await readFile(path.join(root, relative), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      drift.push(`${relative}: missing`);
      continue;
    }
    if (committed !== text) {
      drift.push(`${relative}: differs from its template`);
    }
  }
  return drift;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2] ?? "check";
  const outputs = renderAllCallers();
  if (mode === "write") {
    for (const [relative, text] of Object.entries(outputs)) {
      const targetPath = path.join(ROOT, relative);
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, text);
    }
    process.stdout.write(`workflow-callers: wrote ${Object.keys(outputs).length} files\n`);
  } else if (mode === "check") {
    const drift = await diffCallers(outputs);
    if (drift.length > 0) {
      for (const line of drift) process.stderr.write(`drift: ${line}\n`);
      process.stderr.write(
        "Run `node distribution/render-workflow-callers.mjs write` and commit the result.\n",
      );
      process.exit(1);
    }
    process.stdout.write(
      `workflow-callers: all ${Object.keys(outputs).length} callers match their templates\n`,
    );
  } else {
    process.stderr.write(`usage: render-workflow-callers.mjs [check|write], got ${mode}\n`);
    process.exit(2);
  }
}
