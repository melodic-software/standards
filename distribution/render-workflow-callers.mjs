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

const LANES_ENABLED = `\${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}`;
const IS_REFUSED_MANUAL_RUN = `\${{ (github.event_name == 'workflow_dispatch') != (needs.verify-trigger.outputs.proceed == 'true') }}`;
const VERIFY_PROCEED = `\${{ needs.verify-trigger.outputs.proceed || 'false' }}`;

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
      && needs.resolve-review-trigger.outputs.pr-author == '${appSlug}[bot]'
      && startsWith(needs.resolve-review-trigger.outputs.head-ref, 'version-bump/') }}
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
    if: ${LANES_ENABLED}
    concurrency:
      group: \${{ github.workflow }}-\${{ inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number || github.run_id }}-refused-${IS_REFUSED_MANUAL_RUN}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/unblock-pull-request.yml")}
    with:
      verify-proceed: ${VERIFY_PROCEED}
      pr-number: \${{ format('{0}', inputs['pr-number'] || github.event.workflow_run.pull_requests[0].number) }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"trigger-event":{3},"failed-run-id":{4},"failed-head-sha":{5}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent), toJSON(github.event.workflow_run.event || github.event_name), toJSON(format('{0}', github.event.workflow_run.id)), toJSON(github.event.workflow_run.head_sha)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

const RESOLVE_JOB = `  resolve-review-trigger:
    name: Resolve Review Trigger
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled() && vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name != 'pull_request' || github.event.action == 'ready_for_review' || github.event.label.name == 'needs-human' || github.event.label.name == 'do-not-merge') }}
    permissions:
      actions: read
      pull-requests: read
    cache-mode: none
    uses: ${ciUses(".github/workflows/pr-review-resolve-trigger.yml")}
    with:
      verify-proceed: \${{ needs.verify-trigger.outputs.proceed }}
      pr-number: \${{ inputs['pr-number'] }}
      head-sha: \${{ inputs['head-sha'] }}
      require-checks-for-ready: "true"`;

function renderPrReview({ versionBumpApp } = {}) {
  return `name: On Pull Request Review
run-name: \${{ github.event.workflow_run.actor.login == 'dependabot[bot]' && 'Dependabot' || 'PR' }} review \${{ github.event.workflow_run.head_sha || github.event.pull_request.head.sha || github.event.pull_request.number || inputs['pr-number'] }}

on:
  workflow_run:
    workflows: [PR Require Checks]
    types: [completed]
  pull_request:
    types: [unlabeled, ready_for_review]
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

${RESOLVE_JOB}

  review-pull-request:
    name: Review Pull Request
    needs: [verify-trigger, resolve-review-trigger]
    concurrency:
      group: \${{ github.workflow }}-\${{ needs.resolve-review-trigger.outputs.pr-number || github.event.pull_request.number || github.run_id }}
      cancel-in-progress: true
    if: \${{ !cancelled() && needs.resolve-review-trigger.outputs.proceed == 'true' }}
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/review-pull-request.yml")}
    with:
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      head-sha: \${{ needs.resolve-review-trigger.outputs.head-sha }}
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
    name: Analyze Telemetry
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
      workflow-name: \${{ inputs['workflow-name'] || github.event.workflow_run.name || 'PR Require Checks' }}
      close-cleared: \${{ inputs['close-cleared'] || false }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2},"branch":{3}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || ''), toJSON(github.event.repository.default_branch)) }}
`;
}

function renderIssueTriage() {
  return `name: On Issue Triage

on:
  issues:
    types: [opened, reopened]
  workflow_dispatch:
    inputs:
      issue-number:
        description: Positive integer issue number to triage.
        required: true
        type: string

permissions: {}

concurrency:
  group: on-issue-triage-\${{ inputs['issue-number'] || github.event.issue.number || github.run_id }}
  cancel-in-progress: false

jobs:
  verify-trigger:
    name: Verify Trigger
    if: >-
      vars.AUTOMATION_LANES_ENABLED == 'true' &&
      vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      options-json: \${{ format('{{"bot-sender-ids":{0}}}', toJSON(github.event.sender.login == 'github-actions[bot]' && format('{0}', github.event.sender.id) || '')) }}

  triage-work-item:
    name: Triage Work Item
    needs: [verify-trigger]
    if: \${{ !cancelled() && needs.verify-trigger.outputs.proceed == 'true' }}
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/triage-work-item.yml")}
    with:
      issue-number: \${{ inputs['issue-number'] || format('{0}', github.event.issue.number) }}
      options-json: \${{ format('{{"role":"issue-lane","skip-handoff-artifact":true,"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  explore:
    name: Explore
    needs: [verify-trigger, triage-work-item]
    if: >-
      !cancelled() &&
      needs.triage-work-item.outputs.should-invoke-investigation == 'true' &&
      needs.triage-work-item.outputs.investigation-command == 'needs-exploration'
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/explore.yml")}
    with:
      issue-number: \${{ needs.triage-work-item.outputs.issue-number }}
      options-json: \${{ format('{{"command-label":"needs-exploration","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.triage-work-item.outputs.traceparent || needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  research:
    name: Research
    needs: [verify-trigger, triage-work-item]
    if: >-
      !cancelled() &&
      needs.triage-work-item.outputs.should-invoke-investigation == 'true' &&
      needs.triage-work-item.outputs.investigation-command == 'needs-research'
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/research.yml")}
    with:
      issue-number: \${{ needs.triage-work-item.outputs.issue-number }}
      options-json: \${{ format('{{"command-label":"needs-research","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.triage-work-item.outputs.traceparent || needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderCommandLabel() {
  return `name: On Command Label

on:
  issues:
    types: [labeled]
  workflow_dispatch:
    inputs:
      issue-number:
        description: Positive integer issue number for command dispatch.
        required: true
        type: string
      command-label:
        description: Command label to run (needs-exploration or needs-research).
        required: false
        type: choice
        options: [needs-exploration, needs-research]
        default: needs-exploration

permissions: {}

jobs:
  verify-trigger:
    name: Verify Trigger
    if: >-
      vars.AUTOMATION_LANES_ENABLED == 'true' &&
      vars.AUTOMATION_LANES_REPO_ENABLED == 'true' &&
      github.event.sender.type != 'Bot' &&
      (github.event_name != 'issues' || github.event.label.name == 'needs-exploration' || github.event.label.name == 'needs-research')
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      options-json: '{"app-label":"needs-exploration,needs-research"}'

  explore:
    name: Explore
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (inputs['command-label'] || github.event.label.name) == 'needs-exploration'
    concurrency:
      group: on-command-label-\${{ inputs['issue-number'] || github.event.issue.number || github.run_id }}-explore
      cancel-in-progress: false
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/explore.yml")}
    with:
      issue-number: \${{ inputs['issue-number'] || format('{0}', github.event.issue.number) }}
      options-json: \${{ format('{{"command-label":"needs-exploration","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  research:
    name: Research
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (inputs['command-label'] || github.event.label.name) == 'needs-research'
    concurrency:
      group: on-command-label-\${{ inputs['issue-number'] || github.event.issue.number || github.run_id }}-research
      cancel-in-progress: false
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/research.yml")}
    with:
      issue-number: \${{ inputs['issue-number'] || format('{0}', github.event.issue.number) }}
      options-json: \${{ format('{{"command-label":"needs-research","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderWorkAdmission() {
  return `name: On Work Admission

on:
  schedule:
    - cron: "23 4 * * *"
  workflow_dispatch:
    inputs:
      issue-number:
        description: Optional issue number to admit; blank evaluates all eligible candidates.
        required: false
        type: string
        default: ""

permissions: {}

jobs:
${VERIFY_TRIGGER_JOB}

  admit-work-items:
    name: Admit Work Items
    needs: [verify-trigger]
    if: >-
      \${{ !cancelled()
      && vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'schedule'
        || needs.verify-trigger.outputs.proceed == 'true') }}
    concurrency:
      group: on-work-admission-admission
      cancel-in-progress: false
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/admit-work-items.yml")}
    with:
      issue-number: \${{ inputs['issue-number'] || '' }}
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
`;
}

function renderWorkImplement() {
  return `name: On Work Implement

on:
  issues:
    types: [field_added]
  workflow_run:
    workflows: [PR Require Checks]
    types: [completed]
    branches: [main]
  workflow_dispatch:
    inputs:
      issue-number:
        description: Optional explicit issue number; blank allocates next eligible WIP slot.
        required: false
        type: string
        default: ""

permissions: {}

jobs:
  verify-trigger:
    name: Verify Trigger
    if: >-
      vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && (github.event_name == 'workflow_dispatch'
        || github.event.issue_field_value.option.name == 'agent-ready'
        || github.event.workflow_run.conclusion == 'success')
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      options-json: '{"app-field-name":"Work status","app-field-option-name":"agent-ready","trusted-workflow-run-path":".github/workflows/pr-require-checks.yml","trusted-workflow-run-job":"CI Status","config-path":"automation.json"}'

  implement-work-item:
    name: Implement Work Item
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (github.event_name != 'issues' || github.event.issue_field_value.option.name == 'agent-ready')
    concurrency:
      group: on-work-implement-\${{ inputs['issue-number'] || github.event.issue.number || 'allocate' }}
      cancel-in-progress: false
    cache-mode: none
    permissions:
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/implement-work-item.yml")}
    with:
      issue-number: \${{ format('{0}', inputs['issue-number'] || github.event.issue.number || '') }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderPrMerge() {
  return `name: On Pull Request Merge

on:
  workflow_dispatch:
    inputs:
      pr-number:
        description: Positive integer pull request number to reconcile merge state.
        required: true
        type: string
      head-sha:
        description: Exact 40-hex commit SHA under merge evaluation.
        required: true
        type: string
      pipeline-outcome:
        description: Consolidated PR pipeline outcome (pass, hold, or fail).
        required: false
        type: choice
        options: [pass, hold, fail]
        default: pass
      base-ref:
        description: Target base branch name.
        required: false
        type: string
        default: main

permissions: {}

concurrency:
  group: on-pull-request-merge-\${{ inputs['pr-number'] || github.run_id }}
  cancel-in-progress: false

jobs:
  verify-trigger:
    name: Verify Trigger
    if: >-
      github.ref == format('refs/heads/{0}', github.event.repository.default_branch) &&
      vars.AUTOMATION_LANES_ENABLED == 'true' &&
      vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}

  merge-pull-request:
    name: Merge Pull Request
    needs: [verify-trigger]
    if: \${{ !cancelled() && needs.verify-trigger.outputs.proceed == 'true' }}
    cache-mode: none
    permissions:
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/merge-pull-request.yml")}
    with:
      pr-number: \${{ inputs['pr-number'] }}
      head-sha: \${{ inputs['head-sha'] }}
      pipeline-outcome: \${{ inputs['pipeline-outcome'] || 'pass' }}
      options-json: \${{ format('{{"base-ref":{0},"verify-hold":"false","merge-enabled":"true","is-fork":"false","is-draft":"false","config-path":"automation.json","broker-url":{1},"broker-audience":{2},"traceparent":{3}}}', toJSON(inputs['base-ref'] || 'main'), toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
`;
}

function renderAdHocAgent() {
  return `name: On Ad Hoc Agent

on:
  workflow_dispatch:
    inputs:
      capability:
        description: Canonical capability (simplify-code, tidy-code, scan-architecture, doc-ablation, retro-audit, perf-hill-climb, or custom).
        required: false
        type: choice
        options:
          - simplify-code
          - tidy-code
          - scan-architecture
          - doc-ablation
          - retro-audit
          - perf-hill-climb
          - custom
      mode:
        description: Execution mode (readonly emits artifacts only; draft-pr opens a draft PR on verified diff).
        required: false
        type: choice
        options: [readonly, draft-pr]
        default: readonly
      task_instructions:
        description: Optional bounded owner instructions (required when capability is custom).
        required: false
        type: string
        default: ""
      issue_artifact_ref:
        description: "Optional GitHub Issue Artifact reference (#issue, #issue/num, or #issue:name)."
        required: false
        type: string
        default: ""
      exclude_paths:
        description: Optional newline/comma-separated or JSON array of relative path globs to exclude.
        required: false
        type: string
        default: ""
      context_repos:
        description: Optional comma/newline-separated or JSON array of same-owner sibling repos (owner/repo, max 5) staged read-only.
        required: false
        type: string
        default: ""
      context_repo_ids:
        description: Optional numeric repository IDs matching context_repos (private/internal callers only; leave empty on public repos).
        required: false
        type: string
        default: ""
      prefetch_urls:
        description: Optional comma/newline-separated or JSON array of allowlisted HTTPS doc URLs or 40-hex SHA-pinned raw URLs (max 10).
        required: false
        type: string
        default: ""
      base_branch:
        description: Target base branch for analysis or draft PR creation.
        required: false
        type: string
        default: main

permissions: {}

jobs:
  run-ad-hoc-agent:
    name: Run Ad Hoc Agent
    if: >-
      vars.AUTOMATION_LANES_ENABLED == 'true' &&
      vars.AUTOMATION_LANES_REPO_ENABLED == 'true' &&
      github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
    cache-mode: none
    permissions:
      actions: read
      contents: read
      id-token: write
      issues: read
      pull-requests: read
    uses: ${ciUses(".github/workflows/ad-hoc-agent.yml")}
    with:
      capability: \${{ inputs.capability || 'custom' }}
      mode: \${{ inputs.mode || 'readonly' }}
      task-instructions: \${{ inputs.task_instructions || '' }}
      issue-artifact-ref: \${{ inputs.issue_artifact_ref || '' }}
      exclude-paths: \${{ inputs.exclude_paths || '' }}
      base-branch: \${{ inputs.base_branch || 'main' }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"context-repos":{2},"context-repo-ids":{3},"prefetch-urls":{4}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(inputs.context_repos), toJSON(inputs.context_repo_ids), toJSON(inputs.prefetch_urls)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderGardeningSchedule() {
  return `name: On Gardening Schedule

on:
  schedule:
    - cron: "17 6 * * 1"
    - cron: "17 6 * * 3"
    - cron: "17 6 * * 5"
  workflow_dispatch:
    inputs:
      capability:
        description: Scheduled gardening capability (simplify-code, tidy-code, scan-architecture, doc-ablation, retro-audit, or perf-hill-climb).
        required: false
        type: choice
        options:
          - simplify-code
          - tidy-code
          - scan-architecture
          - doc-ablation
          - retro-audit
          - perf-hill-climb
        default: simplify-code
      mode:
        description: Execution mode (readonly emits artifacts only; draft-pr opens a draft PR on verified diff).
        required: false
        type: choice
        options: [readonly, draft-pr]
        default: readonly
      base_branch:
        description: Target base branch for analysis or draft PR creation.
        required: false
        type: string
        default: main

permissions: {}

jobs:
  run-gardening-schedule:
    name: Run Gardening Schedule
    if: >-
      vars.AUTOMATION_LANES_ENABLED == 'true' &&
      vars.AUTOMATION_LANES_REPO_ENABLED == 'true' &&
      github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
    cache-mode: none
    permissions:
      actions: read
      contents: read
      id-token: write
      issues: read
      pull-requests: read
    uses: ${ciUses(".github/workflows/ad-hoc-agent.yml")}
    with:
      capability: \${{ inputs.capability || (github.event.schedule == '17 6 * * 3' && 'perf-hill-climb') || (github.event.schedule == '17 6 * * 5' && 'doc-ablation') || 'simplify-code' }}
      mode: \${{ inputs.mode || 'readonly' }}
      base-branch: \${{ inputs.base_branch || 'main' }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderStatefulVerify() {
  return `name: PR Verify Stateful

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  workflow_dispatch:
    inputs:
      enforcement-mode:
        description: Enforcement mode (advisory or enforcing).
        required: false
        type: choice
        options: [advisory, enforcing]
        default: advisory

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  verify-stateful:
    name: Verify Stateful
    cache-mode: none
    permissions:
      contents: read
      pull-requests: write
    uses: ${ciUses(".github/workflows/pr-verify-stateful.yml")}
    with:
      config-path: automation.json
      enforcement-mode: \${{ inputs['enforcement-mode'] || 'advisory' }}
      attach-pr-artifact: true
`;
}

export function renderAllCallers() {
  const adHocAgent = renderAdHocAgent();
  const gardeningSchedule = renderGardeningSchedule();
  const prCheckContract = renderPrCheckContract();
  const prUnblock = renderPrUnblock();
  const codeqlScan = renderCodeqlScan();
  const commandLabel = renderCommandLabel();
  const issueTriage = renderIssueTriage();
  const prMerge = renderPrMerge();
  const workAdmission = renderWorkAdmission();
  return {
    "components/ad-hoc-agent/on-ad-hoc-agent.yml": adHocAgent,
    ".github/workflows/on-ad-hoc-agent.yml": adHocAgent,
    "components/codeql-scan/maintenance-scan-codeql.yml": codeqlScan,
    ".github/workflows/maintenance-scan-codeql.yml": codeqlScan,
    "components/command-label/on-command-label.yml": commandLabel,
    ".github/workflows/on-command-label.yml": commandLabel,
    "components/gardening-schedule/on-gardening-schedule.yml": gardeningSchedule,
    ".github/workflows/on-gardening-schedule.yml": gardeningSchedule,
    "components/issue-triage/on-issue-triage.yml": issueTriage,
    ".github/workflows/on-issue-triage.yml": issueTriage,
    "components/pr-check-contract/pr-check-contract.yml": prCheckContract,
    ".github/workflows/pr-check-contract.yml": prCheckContract,
    "components/pr-merge/on-pull-request-merge.yml": prMerge,
    ".github/workflows/on-pull-request-merge.yml": prMerge,
    "components/pr-review/on-pull-request-review.yml": renderPrReview(),
    "components/pr-review/on-pull-request-review-version-bump.yml": renderPrReview({
      versionBumpApp: "melodic-ai",
    }),
    ".github/workflows/on-pull-request-review.yml": renderPrReview({
      versionBumpApp: "melodic-standards-sync",
    }),
    "components/pr-unblock/on-pull-request-unblock.yml": prUnblock,
    ".github/workflows/on-pull-request-unblock.yml": prUnblock,
    "components/red-main-recovery/on-red-main-recovery.yml": renderRedMainRecovery(),
    "components/security-scan/maintenance-scan-secrets-and-code.yml": renderSecurityScan(),
    "components/stateful-verify/pr-verify-stateful.yml": renderStatefulVerify(),
    "components/telemetry-schedule/on-telemetry-schedule.yml": renderTelemetrySchedule(),
    "components/work-admission/on-work-admission.yml": workAdmission,
    ".github/workflows/on-work-admission.yml": workAdmission,
    "components/work-implement/on-work-implement.yml": renderWorkImplement(),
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
