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

export function renderWorkAdmission(ciUses, verifyTriggerJob) {
  return `name: On Work Admission

on:
  workflow_run:
    workflows: [On Issue Triage, PR Require Checks]
    branches: [main]
    types: [completed]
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
${verifyTriggerJob}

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

  admit-work-items-reactive:
    name: Admit Work Items Reactive
    if: >-
      \${{ vars.AUTOMATION_LANES_ENABLED == 'true'
      && vars.AUTOMATION_LANES_REPO_ENABLED == 'true'
      && github.event.workflow_run.conclusion == 'success'
      && github.event.workflow_run.head_repository.full_name == github.repository
      && contains(' issues push schedule workflow_dispatch ', format(' {0} ', github.event.workflow_run.event))
      && (github.event.repository.private != true || vars.CI_BUDGET_ACTIVE_TIER == 'tier-0-ghec') }}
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
      issue-number: ""
      options-json: \${{ format('{{"config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":""}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || '')) }}
`;
}

export function renderWorkImplement(ciUses) {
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
        || (github.event.workflow_run.conclusion == 'success'
          && github.event.workflow_run.event != 'pull_request'))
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
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"traceparent":{2}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(needs.verify-trigger.outputs.traceparent || '')) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

export function renderPrMerge(ciUses) {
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
