#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");

export const DEFAULT_CI_WORKFLOWS_REF = "main";
export const CANARY_CI_WORKFLOWS_REF = "main";

const CI_WORKFLOWS_REPO = "melodic-software/ci-workflows";
const HOSTED_CONTROL_RUNNER = "ubuntu-slim";
const HOSTED_AGENT_RUNNER = "ubuntu-24.04";
const FLEET_RUNNER = `\${{ vars.PRIVATE_CI_RUNNER || 'melodic-ubuntu-24.04-x64' }}`;
const FLEET_CONTROL_RUNNER = `\${{ vars.PRIVATE_CI_CONTROL_RUNNER || 'melodic-ubuntu-24.04-x64' }}`;
const FLEET_REVIEW_AGENT_RUNNER = `\${{ vars.PRIVATE_CI_REVIEW_RUNNER || 'melodic-review-ubuntu-24.04-x64' }}`;

function ciUses(relativePath, ref = DEFAULT_CI_WORKFLOWS_REF) {
  return `${CI_WORKFLOWS_REPO}/${relativePath}@${ref}`;
}

function formatCacheModeLine(cacheMode) {
  return cacheMode ? `    cache-mode: ${cacheMode}\n` : "";
}

function renderVerifyTriggerJob({ verifyRunner, cacheModeLine, ref }) {
  return `  verify-trigger:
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
${cacheModeLine}    uses: ${ciUses(".github/workflows/verify-trigger.yml", ref)}
    with:
      runner: ${verifyRunner}`;
}

function renderDependabotAutomerge({
  workflowName,
  sourcePath,
  componentName,
  runner,
  ref = CANARY_CI_WORKFLOWS_REF,
}) {
  return `name: ${workflowName}

# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.
# Source of truth: melodic-software/standards,
# ${sourcePath} (the \`${componentName}\`
# component in distribution/sync-manifest.yml). Downstream edits are
# overwritten by the next sync PR; change the component upstream, or move the
# component to \`locally-owned\` in the manifest to customize.

on:
  pull_request:

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  pr-automerge-dependabot:
    name: PR Automerge Dependabot
    if: github.event.pull_request.user.login == 'dependabot[bot]'
    permissions:
      contents: write # enablePullRequestAutoMerge requires it.
      issues: read # pr-automerge-dependabot reusable workflow requires it.
      pull-requests: write # Arm or disarm auto-merge; list the PR's commits.
    uses: ${ciUses(".github/workflows/pr-automerge-dependabot.yml", ref)}
    with:
      runner: ${runner}
`;
}

function renderCodeqlScan({ workflowName, cron, runner, ref = CANARY_CI_WORKFLOWS_REF }) {
  return `name: ${workflowName}

on:
  schedule:
    - cron: "${cron}"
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
    name: ${workflowName}
    permissions:
      actions: read
      contents: read
      security-events: write
    uses: ${ciUses(".github/workflows/maintenance-scan-codeql.yml", ref)}
    with:
      runner: ${runner}
      force: \${{ inputs.force || false }}
`;
}

function renderSecurityScan({ workflowName, cron, runner, ref = DEFAULT_CI_WORKFLOWS_REF }) {
  return `name: ${workflowName}

on:
  schedule:
    - cron: "${cron}"
  workflow_dispatch:

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false

jobs:
  maintenance-scan-secrets-and-code:
    name: ${workflowName}
    permissions:
      contents: read
    uses: ${ciUses(".github/workflows/maintenance-scan-secrets-and-code.yml", ref)}
    with:
      runner: ${runner}
`;
}

function renderPrCheckContract({
  workflowName,
  runner,
  cacheMode,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  return `name: ${workflowName}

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
    name: ${workflowName}
    runs-on: ${runner}
    timeout-minutes: 5
${cacheModeLine}    permissions:
      contents: read
      pull-requests: write
    steps:
      - name: Check pull-request contract
        uses: ${ciUses(".github/actions/pr-require-checks/check-pr-contract", ref)}
`;
}

function renderVersionBumpAutomerge({ runner, appSlug }, cacheModeLine, ref) {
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
${cacheModeLine}    uses: ${ciUses(".github/workflows/pr-automerge-version-bump.yml", ref)}
    with:
      runner: ${runner}
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      app-slug: ${appSlug}
`;
}

function renderPrUnblock({
  workflowName,
  verifyRunner,
  agentRunner,
  controlRunner,
  cacheMode,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  const verifyJob = renderVerifyTriggerJob({ verifyRunner, cacheModeLine, ref });
  return `name: ${workflowName}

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
${verifyJob}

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
${cacheModeLine}    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/unblock-pull-request.yml", ref)}
    with:
      agent-runner: ${agentRunner}
      control-runner: ${controlRunner}
      pr-number: \${{ format('{0}', inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number) }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"trigger-event":{3},"failed-run-id":{4},"failed-head-sha":{5}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent), toJSON(github.event.workflow_run.event || github.event_name), toJSON(format('{0}', github.event.workflow_run.id)), toJSON(github.event.workflow_run.head_sha)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
      CUSTOM_AGENT_TOKEN: \${{ secrets.CUSTOM_AGENT_TOKEN }}
      GEMINI_API_KEY: \${{ secrets.GEMINI_API_KEY }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
`;
}

function renderPrReview({
  workflowName,
  verifyRunner,
  resolveRunner,
  agentRunner,
  controlRunner,
  cacheMode,
  versionBumpAutomerge,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  const verifyJob = renderVerifyTriggerJob({ verifyRunner, cacheModeLine, ref });
  const automergeJob = versionBumpAutomerge
    ? renderVersionBumpAutomerge(versionBumpAutomerge, cacheModeLine, ref)
    : "";
  return `name: ${workflowName}

on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened, unlabeled]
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
${verifyJob}

  resolve-review-trigger:
    name: Resolve Review Trigger
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'pull_request'
        || needs.verify-trigger.outputs.proceed == 'true') }}
    runs-on: ${resolveRunner}
    timeout-minutes: 5
${cacheModeLine}    permissions:
      pull-requests: read
    outputs:
      proceed: \${{ steps.resolve.outputs.proceed }}
      pr-number: \${{ steps.resolve.outputs.pr-number }}
      head-sha: \${{ steps.resolve.outputs.head-sha }}
    steps:
      - name: Evaluate review trigger and resolve head SHA
        id: resolve
        uses: ${ciUses(".github/actions/resolve-pr-review-trigger", ref)}
        with:
          event-name: \${{ github.event_name }}
          verify-proceed: \${{ needs.verify-trigger.outputs.proceed }}
          pr-number: \${{ inputs['pr-number'] }}
          head-sha: \${{ inputs['head-sha'] }}
          token: \${{ github.token }}

  review-pull-request:
    name: Review Pull Request
    needs: [verify-trigger, resolve-review-trigger]
    concurrency:
      group: \${{ github.workflow }}-\${{ needs.resolve-review-trigger.outputs.pr-number || github.event.pull_request.number || github.run_id }}
      cancel-in-progress: true
    if: \${{ !cancelled() && needs.resolve-review-trigger.outputs.proceed == 'true' }}
${cacheModeLine}    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/review-pull-request.yml", ref)}
    with:
      agent-runner: ${agentRunner}
      control-runner: ${controlRunner}
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      head-sha: \${{ needs.resolve-review-trigger.outputs.head-sha }}
      options-json: \${{ format('{{"stage":{0},"role":"reviews","config-path":"automation.json","broker-url":{1},"broker-audience":{2},"traceparent":{3}}}', toJSON(inputs.stage || 'all'), toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
      CUSTOM_AGENT_TOKEN: \${{ secrets.CUSTOM_AGENT_TOKEN }}
      GEMINI_API_KEY: \${{ secrets.GEMINI_API_KEY }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
${automergeJob}`;
}

function renderTelemetrySchedule({
  workflowName,
  cron,
  verifyRunner,
  runner,
  cacheMode,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  const verifyJob = renderVerifyTriggerJob({ verifyRunner, cacheModeLine, ref });
  return `name: ${workflowName}

on:
  schedule:
    - cron: "${cron}"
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
${verifyJob}

  analyze-telemetry:
    name: Analyze Telemetry
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'schedule'
        || needs.verify-trigger.outputs.proceed == 'true') }}
${cacheModeLine}    permissions:
      actions: read
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/analyze-telemetry.yml", ref)}
    with:
      runner: ${runner}
      lookback-days: \${{ inputs['lookback-days'] || '14' }}
      config-path: automation.json
      broker-url: \${{ vars.LANES_BROKER_URL }}
      broker-audience: \${{ vars.LANES_BROKER_AUDIENCE }}
      traceparent: \${{ needs.verify-trigger.outputs.traceparent }}
`;
}

function renderRedMainRecovery({
  workflowName,
  verifyRunner,
  runner,
  cacheMode,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  const verifyJob = renderVerifyTriggerJob({ verifyRunner, cacheModeLine, ref });
  return `name: ${workflowName}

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
${verifyJob}

  recover-red-main:
    name: Recover Red Main
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && (needs.verify-trigger.outputs.proceed == 'true'
        || (vars.AUTOMATION_LANES_ENABLED == 'true'
          && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
          && github.event.workflow_run.event == 'push')) }}
    concurrency:
      group: \${{ github.workflow }}-\${{ github.event.repository.default_branch }}
      cancel-in-progress: false
${cacheModeLine}    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/recover-red-main.yml", ref)}
    with:
      runner: ${runner}
      run-id: \${{ format('{0}', inputs['run-id'] || github.event.workflow_run.id || '') }}
      head-sha: \${{ inputs['head-sha'] || github.event.workflow_run.head_sha || '' }}
      workflow-name: \${{ inputs['workflow-name'] || github.event.workflow_run.name || 'PR Require Checks' }}
      close-cleared: \${{ inputs['close-cleared'] || github.event.workflow_run.conclusion == 'success' }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"branch":{3}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || ''), toJSON(github.event.repository.default_branch)) }}
`;
}

function renderSilentRevertCanary({
  workflowName,
  runner,
  cacheMode,
  ref = DEFAULT_CI_WORKFLOWS_REF,
}) {
  const cacheModeLine = formatCacheModeLine(cacheMode);
  return `name: ${workflowName}

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref_name }}
  cancel-in-progress: false

jobs:
  detect-silent-revert:
    name: Detect Silent Revert
    if: >-
      \${{ vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}
${cacheModeLine}    permissions:
      contents: read
    uses: ${ciUses(".github/workflows/post-merge-detect-silent-revert.yml", ref)}
    with:
      runner: ${runner}
      event-before: \${{ github.event.before }}
      event-after: \${{ github.event.after }}
      verify-known-incidents: false
      verify-restoration: false
`;
}

export const CALLER_SPECS = [
  {
    template: "codeql-scan",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/maintenance-scan-codeql.yml",
    componentName: "codeql-scan",
    cron: "17 7 * * *",
    runner: HOSTED_AGENT_RUNNER,
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "dependabot-automerge",
    variant: "hosted",
    workflowName: "PR Automerge Dependabot Hosted",
    sourcePath: "components/dependabot-automerge/dependabot-automerge.yml",
    componentName: "dependabot-automerge-caller",
    runner: HOSTED_CONTROL_RUNNER,
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "dependabot-automerge",
    variant: "fleet",
    workflowName: "PR Automerge Dependabot",
    sourcePath: "components/dependabot-automerge/dependabot-automerge-fleet.yml",
    componentName: "dependabot-automerge-fleet-caller",
    runner: FLEET_CONTROL_RUNNER,
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-check-contract",
    variant: "hosted",
    workflowName: "PR Check Contract",
    sourcePath: "components/pr-check-contract/pr-check-contract.yml",
    componentName: "pr-check-contract-caller",
    runner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-check-contract",
    variant: "canary",
    workflowName: "PR Check Contract",
    sourcePath: "components/pr-check-contract/pr-check-contract-canary.yml",
    componentName: "pr-check-contract-canary-caller",
    runner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-check-contract",
    variant: "fleet",
    workflowName: "PR Check Contract",
    sourcePath: "components/pr-check-contract/pr-check-contract-fleet.yml",
    componentName: "pr-check-contract-fleet-caller",
    runner: FLEET_CONTROL_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-check-contract",
    variant: "standards",
    workflowName: "PR Check Contract",
    sourcePath: ".github/workflows/pr-check-contract.yml",
    runner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-review",
    variant: "hosted",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review.yml",
    componentName: "pr-review-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    resolveRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-review",
    variant: "canary",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-canary.yml",
    componentName: "pr-review-canary-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    resolveRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-review",
    variant: "fleet",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-fleet.yml",
    componentName: "pr-review-fleet-caller",
    verifyRunner: FLEET_CONTROL_RUNNER,
    resolveRunner: FLEET_CONTROL_RUNNER,
    agentRunner: FLEET_REVIEW_AGENT_RUNNER,
    controlRunner: FLEET_CONTROL_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-review",
    variant: "fleet-version-bump",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-fleet-version-bump.yml",
    componentName: "pr-review-fleet-version-bump-caller",
    verifyRunner: FLEET_CONTROL_RUNNER,
    resolveRunner: FLEET_CONTROL_RUNNER,
    agentRunner: FLEET_REVIEW_AGENT_RUNNER,
    controlRunner: FLEET_CONTROL_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
    versionBumpAutomerge: {
      runner: FLEET_CONTROL_RUNNER,
      appSlug: "melodic-ai",
    },
  },
  {
    template: "pr-review",
    variant: "hosted-version-bump",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-version-bump.yml",
    componentName: "pr-review-version-bump-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    resolveRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
    versionBumpAutomerge: {
      runner: HOSTED_CONTROL_RUNNER,
      appSlug: "melodic-ai",
    },
  },
  {
    template: "pr-review",
    variant: "standards",
    workflowName: "On Pull Request Review",
    sourcePath: ".github/workflows/on-pull-request-review.yml",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    resolveRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
    versionBumpAutomerge: {
      runner: HOSTED_CONTROL_RUNNER,
      appSlug: "melodic-standards-sync",
    },
  },
  {
    template: "pr-unblock",
    variant: "hosted",
    workflowName: "On Pull Request Unblock",
    sourcePath: "components/pr-unblock/on-pull-request-unblock.yml",
    componentName: "pr-unblock-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-unblock",
    variant: "canary",
    workflowName: "On Pull Request Unblock",
    sourcePath: "components/pr-unblock/on-pull-request-unblock-canary.yml",
    componentName: "pr-unblock-canary-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-unblock",
    variant: "fleet",
    workflowName: "On Pull Request Unblock",
    sourcePath: "components/pr-unblock/on-pull-request-unblock-fleet.yml",
    componentName: "pr-unblock-fleet-caller",
    verifyRunner: FLEET_CONTROL_RUNNER,
    agentRunner: FLEET_RUNNER,
    controlRunner: FLEET_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "pr-unblock",
    variant: "standards",
    workflowName: "On Pull Request Unblock",
    sourcePath: ".github/workflows/on-pull-request-unblock.yml",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    agentRunner: HOSTED_AGENT_RUNNER,
    controlRunner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "telemetry-schedule",
    variant: "hosted",
    workflowName: "On Telemetry Schedule",
    sourcePath: "components/telemetry-schedule/on-telemetry-schedule.yml",
    componentName: "telemetry-schedule-caller",
    cron: "13 5 * * *",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    runner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "telemetry-schedule",
    variant: "canary",
    workflowName: "On Telemetry Schedule",
    sourcePath: "components/telemetry-schedule/on-telemetry-schedule-canary.yml",
    componentName: "telemetry-schedule-canary-caller",
    cron: "13 5 * * *",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    runner: HOSTED_CONTROL_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "telemetry-schedule",
    variant: "fleet",
    workflowName: "On Telemetry Schedule",
    sourcePath: "components/telemetry-schedule/on-telemetry-schedule-fleet.yml",
    componentName: "telemetry-schedule-fleet-caller",
    cron: "13 5 * * *",
    verifyRunner: FLEET_CONTROL_RUNNER,
    runner: FLEET_CONTROL_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "red-main-recovery",
    variant: "hosted",
    workflowName: "On Red Main Recovery",
    sourcePath: "components/red-main-recovery/on-red-main-recovery.yml",
    componentName: "red-main-recovery-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    runner: HOSTED_AGENT_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "red-main-recovery",
    variant: "canary",
    workflowName: "On Red Main Recovery",
    sourcePath: "components/red-main-recovery/on-red-main-recovery-canary.yml",
    componentName: "red-main-recovery-canary-caller",
    verifyRunner: HOSTED_CONTROL_RUNNER,
    runner: HOSTED_AGENT_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "red-main-recovery",
    variant: "fleet",
    workflowName: "On Red Main Recovery",
    sourcePath: "components/red-main-recovery/on-red-main-recovery-fleet.yml",
    componentName: "red-main-recovery-fleet-caller",
    verifyRunner: FLEET_CONTROL_RUNNER,
    runner: FLEET_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "security-scan",
    workflowName: "Maintenance Scan Secrets And Code",
    sourcePath: "components/security-scan/maintenance-scan-secrets-and-code-fleet.yml",
    componentName: "security-scan-caller",
    cron: "37 8 * * 0",
    runner: FLEET_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "silent-revert-canary",
    variant: "hosted",
    workflowName: "Post Merge Detect Silent Revert",
    sourcePath: "components/silent-revert-canary/post-merge-detect-silent-revert.yml",
    componentName: "silent-revert-canary-caller",
    runner: HOSTED_AGENT_RUNNER,
    cacheMode: "none",
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
  {
    template: "silent-revert-canary",
    variant: "canary",
    workflowName: "Post Merge Detect Silent Revert",
    sourcePath: "components/silent-revert-canary/post-merge-detect-silent-revert-canary.yml",
    componentName: "silent-revert-canary-main-caller",
    runner: HOSTED_AGENT_RUNNER,
    cacheMode: "none",
    ref: CANARY_CI_WORKFLOWS_REF,
  },
  {
    template: "silent-revert-canary",
    variant: "fleet",
    workflowName: "Post Merge Detect Silent Revert",
    sourcePath: "components/silent-revert-canary/post-merge-detect-silent-revert-fleet.yml",
    componentName: "silent-revert-canary-fleet-caller",
    runner: FLEET_RUNNER,
    ref: DEFAULT_CI_WORKFLOWS_REF,
  },
];

const RENDERERS = {
  "codeql-scan": renderCodeqlScan,
  "dependabot-automerge": renderDependabotAutomerge,
  "pr-check-contract": renderPrCheckContract,
  "pr-review": renderPrReview,
  "pr-unblock": renderPrUnblock,
  "red-main-recovery": renderRedMainRecovery,
  "security-scan": renderSecurityScan,
  "silent-revert-canary": renderSilentRevertCanary,
  "telemetry-schedule": renderTelemetrySchedule,
};

export function renderAllCallers(specs = CALLER_SPECS) {
  return Object.fromEntries(
    specs.map((spec) => {
      const render = RENDERERS[spec.template];
      if (!render) {
        throw new Error(`Unknown workflow caller template: ${spec.template}`);
      }
      return [spec.sourcePath, render(spec)];
    }),
  );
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
      drift.push(`${relative}: differs from parameterized template`);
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
      `workflow-callers: all ${Object.keys(outputs).length} callers match their parameterized templates\n`,
    );
  } else {
    process.stderr.write(`usage: render-workflow-callers.mjs [check|write], got ${mode}\n`);
    process.exit(2);
  }
}
