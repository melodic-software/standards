#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");

const LIGHT_RUNNER = `\${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`;

function ciUses(relativePath) {
  return `melodic-software/ci-workflows/${relativePath}@main`;
}

const VERIFY_TRIGGER_JOB = `  verify-trigger:
    name: Verify Trigger
    if: >-
      github.event_name == 'workflow_dispatch'
      && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
    permissions:
      actions: read
      contents: read
      issues: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}`;

function renderCodeqlScan() {
  return `name: Maintenance Scan CodeQL

on:
  schedule:
    - cron: "17 7 * * *"
  workflow_dispatch:
    inputs:
      force:
        description: Run CodeQL analysis even when the latest scan is current.
        required: false
        type: boolean
        default: false

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false

jobs:
  maintenance-scan-codeql:
    name: Maintenance Scan CodeQL
    permissions:
      actions: read
      contents: read
      security-events: write
    cache-mode: none
    uses: ${ciUses(".github/workflows/maintenance-scan-codeql.yml")}
    with:
      force: \${{ inputs.force || false }}
`;
}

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
    name: Maintenance Scan Secrets And Code
    permissions:
      contents: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/maintenance-scan-secrets-and-code.yml")}
`;
}

function renderPrCheckContract() {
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
    runs-on: ${LIGHT_RUNNER}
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

function renderVersionBumpAutomerge(appSlug) {
  return `
  pr-automerge-version-bump:
    name: PR Automerge Version Bump
    needs: [resolve-review-trigger, review-pull-request]
    if: >-
      \${{ !cancelled()
      && needs.review-pull-request.outputs.pipeline-outcome == 'pass'
      && github.event.pull_request.user.login == '${appSlug}[bot]'
      && startsWith(github.event.pull_request.head.ref, 'version-bump/') }}
    permissions:
      contents: write
      issues: read
      pull-requests: write
    cache-mode: none
    uses: ${ciUses(".github/workflows/pr-automerge-version-bump.yml")}
    with:
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      app-slug: ${appSlug}
`;
}

function renderPrUnblock() {
  return `name: On Pull Request Unblock

on:
  workflow_run:
    workflows: [On Pull Request Review, PR Require Checks]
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
    name: Unblock Pull Request
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && (needs.verify-trigger.outputs.proceed == 'true'
        || (vars.AUTOMATION_LANES_ENABLED == 'true'
          && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
          && github.event.workflow_run.pull_requests[0].number != null)) }}
    concurrency:
      group: \${{ github.workflow }}-\${{ inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number || github.run_id }}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/unblock-pull-request.yml")}
    with:
      pr-number: \${{ format('{0}', inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number) }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"trigger-event":{3},"failed-run-id":{4},"failed-head-sha":{5}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent), toJSON(github.event.workflow_run.event || github.event_name), toJSON(format('{0}', github.event.workflow_run.id)), toJSON(github.event.workflow_run.head_sha)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

const OWN_RESOLVE_JOBS = `  resolve-review-trigger:
    name: Resolve Review Trigger
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'pull_request'
        || needs.verify-trigger.outputs.proceed == 'true') }}
    runs-on: ${LIGHT_RUNNER}
    timeout-minutes: 5
    cache-mode: none
    permissions:
      pull-requests: read
    outputs:
      proceed: \${{ steps.resolve.outputs.proceed }}
      pr-number: \${{ steps.resolve.outputs.pr-number }}
      head-sha: \${{ steps.resolve.outputs.head-sha }}
    steps:
      - name: Evaluate review trigger and resolve head SHA
        id: resolve
        uses: ${ciUses(".github/actions/resolve-pr-review-trigger")}
        with:
          event-name: \${{ github.event_name }}
          verify-proceed: \${{ needs.verify-trigger.outputs.proceed }}
          pr-number: \${{ inputs['pr-number'] }}
          head-sha: \${{ inputs['head-sha'] }}
          token: \${{ github.token }}

  resolve-dependabot-review:
    name: Resolve Dependabot Review
    if: >-
      \${{ vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.DEPENDABOT_REVIEW_ENABLED == 'true'
      && github.event.workflow_run.actor.login == 'dependabot[bot]' }}
    runs-on: ${LIGHT_RUNNER}
    timeout-minutes: 5
    cache-mode: none
    permissions:
      actions: read
      pull-requests: read
    outputs:
      proceed: \${{ steps.resolve.outputs.proceed }}
      pr-number: \${{ steps.resolve.outputs.pr-number }}
      head-sha: \${{ steps.resolve.outputs.head-sha }}
    steps:
      - name: Resolve the update that Dependabot pushed
        id: resolve
        if: >-
          \${{ vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
          && github.event.workflow_run.head_repository.full_name == github.repository }}
        uses: ${ciUses(".github/actions/resolve-pr-review-trigger")}
        with:
          event-name: \${{ github.event_name }}
          dependabot-review-enabled: \${{ vars.DEPENDABOT_REVIEW_ENABLED }}
          token: \${{ github.token }}`;

const SHARED_RESOLVE_JOB = `  resolve-review-trigger:
    name: Resolve Review Trigger
    needs: [verify-trigger]
    if: \${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}
    permissions:
      actions: read
      pull-requests: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/pr-review-resolve-trigger.yml")}
    with:
      verify-proceed: \${{ needs.verify-trigger.outputs.proceed }}
      pr-number: \${{ inputs['pr-number'] }}
      head-sha: \${{ inputs['head-sha'] }}`;

function renderPrReview({ versionBumpApp, callsSharedTrigger = true } = {}) {
  const resolvers = [
    "resolve-review-trigger",
    ...(callsSharedTrigger ? [] : ["resolve-dependabot-review"]),
  ];
  const resolved = (output) =>
    resolvers.map((job) => `needs.${job}.outputs.${output}`).join(" || ");
  const proceeds = resolvers.map((job) => `needs.${job}.outputs.proceed == 'true'`).join(" || ");
  const reviewRuns = callsSharedTrigger ? proceeds : `(${proceeds})`;
  const eventNumber = callsSharedTrigger ? " || github.event.pull_request.number" : "";
  return `name: On Pull Request Review
run-name: \${{ github.event_name == 'workflow_run' && format('Dependabot review {0}', github.event.workflow_run.head_sha) || '' }}

on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened, unlabeled]
  workflow_run:
    workflows: [PR Require Checks]
    types: [requested]
    branches: ["dependabot/**"]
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
${VERIFY_TRIGGER_JOB}

${callsSharedTrigger ? SHARED_RESOLVE_JOB : OWN_RESOLVE_JOBS}

  review-pull-request:
    name: Review Pull Request
    needs: [verify-trigger, ${resolvers.join(", ")}]
    concurrency:
      group: \${{ github.workflow }}-\${{ ${resolved("pr-number")}${eventNumber} || github.run_id }}
      cancel-in-progress: true
    if: \${{ !cancelled() && ${reviewRuns} }}
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/review-pull-request.yml")}
    with:
      pr-number: \${{ ${resolved("pr-number")} }}
      head-sha: \${{ ${resolved("head-sha")} }}
      options-json: \${{ format('{{"stage":{0},"role":"reviews","config-path":"automation.json","broker-url":{1},"broker-audience":{2},"traceparent":{3}}}', toJSON(inputs.stage || 'all'), toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
${versionBumpApp ? renderVersionBumpAutomerge(versionBumpApp) : ""}`;
}

function renderTelemetrySchedule() {
  return `name: On Telemetry Schedule

on:
  schedule:
    - cron: "13 5 * * *"
  workflow_dispatch:
    inputs:
      lookback-days:
        description: Positive integer lookback window in days (1 to 90).
        required: false
        type: string
        default: "14"

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false

jobs:
${VERIFY_TRIGGER_JOB}

  analyze-telemetry:
    name: Analyze Telemetry
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'schedule'
        || needs.verify-trigger.outputs.proceed == 'true') }}
    cache-mode: none
    permissions:
      actions: read
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/analyze-telemetry.yml")}
    with:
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
    workflows: [PR Require Checks]
    branches: [main]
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
        default: PR Require Checks
      close-cleared:
        description: Close open demotion issues when the default branch is green.
        required: false
        type: boolean
        default: false

permissions: {}

jobs:
${VERIFY_TRIGGER_JOB}

  recover-red-main:
    name: Recover Red Main
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && (needs.verify-trigger.outputs.proceed == 'true'
        || (vars.AUTOMATION_LANES_ENABLED == 'true'
          && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
          && contains(',push,schedule,', format(',{0},', github.event.workflow_run.event)))) }}
    concurrency:
      group: \${{ github.workflow }}-\${{ github.event.repository.default_branch }}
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
      run-id: \${{ format('{0}', inputs['run-id'] || github.event.workflow_run.id || '') }}
      head-sha: \${{ inputs['head-sha'] || github.event.workflow_run.head_sha || '' }}
      workflow-name: \${{ inputs['workflow-name'] || github.event.workflow_run.name || 'PR Require Checks' }}
      close-cleared: \${{ inputs['close-cleared'] || github.event.workflow_run.conclusion == 'success' }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"branch":{3}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || ''), toJSON(github.event.repository.default_branch)) }}
`;
}

/** Every rendered file: the synced component first, then standards' own copy where it has one. */
export function renderAllCallers() {
  const prCheckContract = renderPrCheckContract();
  const prUnblock = renderPrUnblock();
  const codeqlScan = renderCodeqlScan();
  return {
    "components/codeql-scan/maintenance-scan-codeql.yml": codeqlScan,
    ".github/workflows/maintenance-scan-codeql.yml": codeqlScan,
    "components/pr-check-contract/pr-check-contract.yml": prCheckContract,
    ".github/workflows/pr-check-contract.yml": prCheckContract,
    "components/pr-review/on-pull-request-review.yml": renderPrReview(),
    "components/pr-review/on-pull-request-review-version-bump.yml": renderPrReview({
      versionBumpApp: "melodic-ai",
    }),
    ".github/workflows/on-pull-request-review.yml": renderPrReview({
      versionBumpApp: "melodic-standards-sync",
      callsSharedTrigger: false,
    }),
    "components/pr-unblock/on-pull-request-unblock.yml": prUnblock,
    ".github/workflows/on-pull-request-unblock.yml": prUnblock,
    "components/red-main-recovery/on-red-main-recovery.yml": renderRedMainRecovery(),
    "components/security-scan/maintenance-scan-secrets-and-code.yml": renderSecurityScan(),
    "components/telemetry-schedule/on-telemetry-schedule.yml": renderTelemetrySchedule(),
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
