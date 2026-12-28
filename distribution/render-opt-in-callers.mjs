import { NEEDS_HUMAN_LABEL, PREVIEW_LABEL } from "./caller-labels.mjs";

const READONLY_MODE = "readonly";
const VERIFY_MODE = "verify";
const DRAFT_PR_MODE = "draft-pr";
const PR_MODE = "pr";
const AD_HOC_MODES = [READONLY_MODE, VERIFY_MODE, DRAFT_PR_MODE, PR_MODE];

export function renderAdHocAgent(ciUses) {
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
        description: Execution mode (${READONLY_MODE} emits artifacts only; ${VERIFY_MODE} runs sandboxed tests and emits artifacts only; ${DRAFT_PR_MODE} opens a draft PR; ${PR_MODE} opens a ready PR on verified diff).
        required: false
        type: choice
        options: [${AD_HOC_MODES.join(", ")}]
        default: ${READONLY_MODE}
      hold:
        description: Apply ${NEEDS_HUMAN_LABEL} hold label on ready PR so CI and AI review run while auto-merge stays blocked.
        required: false
        type: boolean
        default: false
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
      mode: \${{ inputs.mode || '${READONLY_MODE}' }}
      task-instructions: \${{ inputs.task_instructions || '' }}
      issue-artifact-ref: \${{ inputs.issue_artifact_ref || '' }}
      exclude-paths: \${{ inputs.exclude_paths || '' }}
      base-branch: \${{ inputs.base_branch || 'main' }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"context-repos":{2},"context-repo-ids":{3},"prefetch-urls":{4},"hold":{5}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(inputs.context_repos || ''), toJSON(inputs.context_repo_ids || ''), toJSON(inputs.prefetch_urls || ''), toJSON(inputs.hold || false)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
      CODEX_AUTH_JSON: \${{ secrets.CODEX_AUTH_JSON }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
      GEMINI_API_KEY: \${{ secrets.GEMINI_API_KEY }}
`;
}

const DEFAULT_GARDENING_CAPABILITY = "simplify-code";
const GARDENING_MAX_OPEN_PRS = 1;
const GARDENING_LANES = [
  { cron: "17 6 * * 1", capability: DEFAULT_GARDENING_CAPABILITY, mode: DRAFT_PR_MODE },
  { cron: "17 6 * * 2", capability: "tidy-code", mode: DRAFT_PR_MODE },
  { cron: "17 6 * * 3", capability: "perf-hill-climb", mode: READONLY_MODE },
  { cron: "17 6 * * 4", capability: "retro-audit", mode: READONLY_MODE },
  { cron: "17 6 * * 5", capability: "doc-ablation", mode: READONLY_MODE },
];

function renderLaneChoice(field, fallback) {
  const choices = GARDENING_LANES.filter((lane) => lane[field] !== fallback).map(
    (lane) => `(github.event.schedule == '${lane.cron}' && '${lane[field]}')`,
  );
  return `\${{ ${[`inputs.${field}`, ...choices, `'${fallback}'`].join(" || ")} }}`;
}

export function renderGardeningSchedule(ciUses) {
  const capabilities = [...GARDENING_LANES.map((lane) => lane.capability), "scan-architecture"];
  return `name: On Gardening Schedule

on:
  schedule:
${GARDENING_LANES.map(({ cron }) => `    - cron: "${cron}"`).join("\n")}
  workflow_dispatch:
    inputs:
      capability:
        description: Gardening capability to run.
        required: false
        type: choice
        options:
${capabilities.map((capability) => `          - ${capability}`).join("\n")}
        default: ${DEFAULT_GARDENING_CAPABILITY}
      mode:
        description: ${READONLY_MODE} emits artifacts only. ${DRAFT_PR_MODE} opens a draft PR for verified changes.
        required: false
        type: choice
        options: [${READONLY_MODE}, ${DRAFT_PR_MODE}]
        default: ${READONLY_MODE}
      base_branch:
        description: Target base branch for analysis or draft PR creation.
        required: false
        type: string
        default: main

permissions: {}

concurrency:
  group: \${{ github.workflow }}
  cancel-in-progress: false
  queue: max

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
      capability: ${renderLaneChoice("capability", DEFAULT_GARDENING_CAPABILITY)}
      mode: ${renderLaneChoice("mode", READONLY_MODE)}
      base-branch: \${{ inputs.base_branch || 'main' }}
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"max-open-prs":${GARDENING_MAX_OPEN_PRS}}}', toJSON(vars.LANES_BROKER_URL), toJSON(vars.LANES_BROKER_AUDIENCE)) }}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

const DEFAULT_PREVIEW_BUILD_DIR = "dist";
const DEFAULT_PREVIEW_LIFECYCLE = "ephemeral";
const PULL_REQUEST_TARGET_KIND = "pr";

export function renderPreviewDeploy(ciUses) {
  return `name: On Preview Deploy

on:
  pull_request:
    types: [labeled, synchronize, reopened]
  workflow_dispatch:
    inputs:
      lifecycle:
        description: Ephemeral previews default to a shared pool. Persistent previews deploy to production on a dedicated Worker.
        required: false
        type: choice
        options: [${DEFAULT_PREVIEW_LIFECYCLE}, persistent]
        default: ${DEFAULT_PREVIEW_LIFECYCLE}
      project_name:
        description: Required for persistent deployments. For ephemeral previews, leave blank to select by repository visibility.
        required: false
        type: string
        default: ""
      build_dir:
        description: Relative subdirectory containing built static/prototype assets.
        required: false
        type: string
        default: ${DEFAULT_PREVIEW_BUILD_DIR}
      target_number:
        description: Optional issue or pull request number for the native GitHub preview artifact.
        required: false
        type: string
        default: ""
      preview_alias:
        description: Optional alias for ephemeral previews. Leave blank for persistent deployments.
        required: false
        type: string
        default: ""

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  deploy-preview:
    name: Deploy Preview
    if: >-
      github.event_name == 'workflow_dispatch' ||
      (github.event.pull_request.head.repo.full_name == github.repository &&
      contains(github.event.pull_request.labels.*.name, '${PREVIEW_LABEL}'))
    cache-mode: none
    permissions:
      contents: read
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/release-deploy-preview.yml")}
    with:
      provider: cloudflare-workers-assets
      lifecycle: \${{ inputs.lifecycle || '${DEFAULT_PREVIEW_LIFECYCLE}' }}
      project-name: \${{ inputs.project_name || '' }}
      build-dir: \${{ inputs.build_dir || '${DEFAULT_PREVIEW_BUILD_DIR}' }}
      target-number: \${{ inputs.target_number || format('{0}', github.event.pull_request.number || '') }}
      commit-sha: \${{ github.event.pull_request.head.sha || github.sha }}
      options-json: \${{ format('{{"preview-alias":{0},"target-kind":{1}}}', toJSON(inputs.preview_alias || ''), toJSON(github.event_name == 'pull_request' && '${PULL_REQUEST_TARGET_KIND}' || '')) }}
    secrets:
      PREVIEW_DEPLOY_TOKEN: \${{ secrets.PREVIEW_DEPLOY_TOKEN }}
      PREVIEW_DEPLOY_ACCOUNT_ID: \${{ secrets.PREVIEW_DEPLOY_ACCOUNT_ID }}
`;
}

export function renderStatefulVerify(ciUses) {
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
