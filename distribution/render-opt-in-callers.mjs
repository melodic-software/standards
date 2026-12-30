import { NEEDS_HUMAN_LABEL } from "./caller-labels.mjs";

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
        description: "Optional GitHub Issue Artifact reference (#issue for the latest artifact, #issue/num, or #issue:name)."
        required: false
        type: string
        default: ""
      closes_issue:
        description: "Optional number of the issue in this repository that the run completes; merging its PR closes it. Needs mode draft-pr or pr."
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
      options-json: \${{ format('{{"role":"automations","config-path":"automation.json","broker-url":{0},"broker-audience":{1},"context-repos":{2},"context-repo-ids":{3},"prefetch-urls":{4},"hold":{5},"closes-issue":{6}}}', toJSON(vars.LANES_BROKER_URL || ''), toJSON(vars.LANES_BROKER_AUDIENCE || ''), toJSON(inputs.context_repos || ''), toJSON(inputs.context_repo_ids || ''), toJSON(inputs.prefetch_urls || ''), toJSON(inputs.hold || false), toJSON(inputs.closes_issue || '')) }}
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
export const GARDENING_LANES = [
  { cron: "17 6 * * 1", capability: DEFAULT_GARDENING_CAPABILITY, mode: DRAFT_PR_MODE },
  { cron: "17 6 * * 2", capability: "tidy-code", mode: DRAFT_PR_MODE },
  { cron: "17 6 * * 3", capability: "perf-hill-climb", mode: READONLY_MODE },
  { cron: "17 6 * * 4", capability: "retro-audit", mode: READONLY_MODE },
  { cron: "17 6 * * 5", capability: "doc-ablation", mode: READONLY_MODE },
];

export const GARDENING_CAPABILITIES = [
  ...GARDENING_LANES.map((lane) => lane.capability),
  "scan-architecture",
];
export const GARDENING_MODES = [READONLY_MODE, DRAFT_PR_MODE];

function renderLaneChoice(field, fallback) {
  const choices = GARDENING_LANES.filter((lane) => lane[field] !== fallback).map(
    (lane) => `(github.event.schedule == '${lane.cron}' && '${lane[field]}')`,
  );
  return `\${{ ${[`inputs.${field}`, ...choices, `'${fallback}'`].join(" || ")} }}`;
}

export function renderGardeningSchedule(ciUses) {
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
${GARDENING_CAPABILITIES.map((capability) => `          - ${capability}`).join("\n")}
        default: ${DEFAULT_GARDENING_CAPABILITY}
      mode:
        description: ${READONLY_MODE} emits artifacts only. ${DRAFT_PR_MODE} opens a draft PR for verified changes.
        required: false
        type: choice
        options: [${GARDENING_MODES.join(", ")}]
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
