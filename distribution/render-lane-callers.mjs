import {
  COMMAND_LABELS,
  changedLabelIsOneOf,
  EXPLORE_LABEL,
  IMPLEMENT_LABEL,
  RESEARCH_LABEL,
} from "./caller-labels.mjs";
import { ONE_BOX_CALL } from "./one-box-call.mjs";

const EVERY_INVESTIGATION = "all";

export function renderIssueTriage(ciUses) {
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
    name: Triage${ONE_BOX_CALL}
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
      options-json: \${{ format('{{"role":"issue-lane","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  explore:
    name: Explore${ONE_BOX_CALL}
    needs: [verify-trigger, triage-work-item]
    if: >-
      !cancelled() &&
      needs.triage-work-item.outputs.should-invoke-investigation == 'true' &&
      (needs.triage-work-item.outputs.investigation-command == '${EXPLORE_LABEL}' ||
      needs.triage-work-item.outputs.investigation-command == '${EVERY_INVESTIGATION}')
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/explore.yml")}
    with:
      issue-number: \${{ needs.triage-work-item.outputs.issue-number }}
      options-json: \${{ format('{{"command-label":"${EXPLORE_LABEL}","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.triage-work-item.outputs.traceparent || needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  research:
    name: Research${ONE_BOX_CALL}
    needs: [verify-trigger, triage-work-item]
    if: >-
      !cancelled() &&
      needs.triage-work-item.outputs.should-invoke-investigation == 'true' &&
      (needs.triage-work-item.outputs.investigation-command == '${RESEARCH_LABEL}' ||
      needs.triage-work-item.outputs.investigation-command == '${EVERY_INVESTIGATION}')
    cache-mode: none
    permissions:
      contents: read
      id-token: write
      issues: write
    uses: ${ciUses(".github/workflows/research.yml")}
    with:
      issue-number: \${{ needs.triage-work-item.outputs.issue-number }}
      options-json: \${{ format('{{"command-label":"${RESEARCH_LABEL}","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.triage-work-item.outputs.traceparent || needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

export function renderCommandLabel(ciUses) {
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
        description: Command label to run (${COMMAND_LABELS.join(" or ")}).
        required: false
        type: choice
        options: [${COMMAND_LABELS.join(", ")}]
        default: ${EXPLORE_LABEL}

permissions: {}

jobs:
  verify-trigger:
    name: Verify Trigger
    if: >-
      github.event.sender.type != 'Bot' &&
      (github.event_name != 'issues' || ${changedLabelIsOneOf(COMMAND_LABELS)})
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      options-json: '{"app-label":"${COMMAND_LABELS.join(",")}"}'
      run-when-disabled: false

  explore:
    name: Explore${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (inputs['command-label'] || github.event.label.name) == '${EXPLORE_LABEL}'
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
      options-json: \${{ format('{{"command-label":"${EXPLORE_LABEL}","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  research:
    name: Research${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (inputs['command-label'] || github.event.label.name) == '${RESEARCH_LABEL}'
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
      options-json: \${{ format('{{"command-label":"${RESEARCH_LABEL}","role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE), toJSON(needs.verify-trigger.outputs.traceparent)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

export function renderWorkImplement(ciUses) {
  return `name: On Work Implement

on:
  issues:
    types: [labeled, closed]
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
      github.event_name == 'workflow_dispatch'
      || github.event.label.name == '${IMPLEMENT_LABEL}'
      || github.event.action == 'closed'
      || (github.event.workflow_run.conclusion == 'success'
        && github.event.workflow_run.event != 'pull_request')
    cache-mode: none
    permissions:
      actions: read
      contents: read
      issues: read
    uses: ${ciUses(".github/workflows/verify-trigger.yml")}
    with:
      options-json: \${{ format('{{"app-label":"${IMPLEMENT_LABEL}","trusted-workflow-run-path":".github/workflows/pr-require-checks.yml","trusted-workflow-run-job":"CI Status","config-path":"automation.json","bot-sender-ids":{0}}}', toJSON(github.event.action == 'closed' && github.event.sender.login == 'melodic-automation-lanes[bot]' && format('{0}', github.event.sender.id) || '')) }}
      run-when-disabled: false

  implement-work-item:
    name: Implement Work Item${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (github.event.label.name == '${IMPLEMENT_LABEL}' || inputs['issue-number'])
    concurrency:
      group: on-work-implement-\${{ inputs['issue-number'] || github.event.issue.number }}
      cancel-in-progress: false
      queue: max
    cache-mode: none
    permissions:
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/implement-work-item.yml")}
    with:
      issue-number: \${{ format('{0}', inputs['issue-number'] || github.event.issue.number) }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}

  allocate-work-item:
    name: Allocate Work Item${ONE_BOX_CALL}
    needs: [verify-trigger]
    if: >-
      needs.verify-trigger.outputs.proceed == 'true' &&
      (github.event.action == 'closed' || github.event_name == 'workflow_run' ||
      (github.event_name == 'workflow_dispatch' && !inputs['issue-number']))
    concurrency:
      group: on-work-implement-allocate
      cancel-in-progress: false
      queue: single
    cache-mode: none
    permissions:
      contents: read
      id-token: write
    uses: ${ciUses(".github/workflows/implement-work-item.yml")}
    with:
      issue-number: ""
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}
