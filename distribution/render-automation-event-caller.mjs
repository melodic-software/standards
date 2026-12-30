import { COMMAND_LABELS } from "./caller-labels.mjs";
import {
  GARDENING_CAPABILITIES,
  GARDENING_LANES,
  GARDENING_MODES,
} from "./render-opt-in-callers.mjs";

const LANES = [
  "command-label",
  "gardening-schedule",
  "issue-triage",
  "pull-request-unblock",
  "red-main-recovery",
  "telemetry-schedule",
  "work-admission",
  "work-implement",
];
const SECRETS = [
  "AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN",
  "FALLBACK_CLAUDE_CODE_OAUTH_TOKEN",
  "ISSUE_LANE_CLAUDE_CODE_OAUTH_TOKEN",
];
const TELEMETRY_CRON = "13 5 * * 1";
const WORK_ADMISSION_CRON = "23 4 * * *";

const renderChoice = (options, indent) => options.map((name) => `${indent}- ${name}`).join("\n");

export function renderAutomationEvent(ciUses, { gateName, reviewName }) {
  const crons = [...GARDENING_LANES.map(({ cron }) => cron), TELEMETRY_CRON, WORK_ADMISSION_CRON];
  return `name: On Automation Event

on:
  issues:
    types: [opened, reopened, labeled, field_added]
  workflow_run:
    workflows: [${gateName}, ${reviewName}]
    branches-ignore: ["gh-readonly-queue/**"]
    types: [completed]
  schedule:
${crons.map((cron) => `    - cron: "${cron}"`).join("\n")}
  workflow_dispatch:
    inputs:
      lane:
        description: Lane to start.
        required: true
        type: choice
        options:
${renderChoice(LANES, "          ")}
      issue-number:
        description: Issue number, required for command-label and issue-triage.
      command-label:
        description: Command label to run.
        type: choice
        options: [${COMMAND_LABELS.join(", ")}]
        default: ${COMMAND_LABELS[0]}
      capability:
        description: Gardening capability to run.
        type: choice
        options:
${renderChoice(GARDENING_CAPABILITIES, "          ")}
        default: ${GARDENING_CAPABILITIES[0]}
      mode:
        description: Gardening mode; readonly emits artifacts only.
        type: choice
        options: [${GARDENING_MODES.join(", ")}]
        default: ${GARDENING_MODES[0]}
      base_branch:
        description: Base branch for gardening.
        default: main
      pr-number:
        description: Pull request number, required for pull-request-unblock.
      run-id:
        description: Workflow run ID for red-main-recovery.
      head-sha:
        description: Commit SHA on the default branch for red-main-recovery.
      workflow-name:
        description: Workflow name for red-main-recovery.
        default: ${gateName}
      close-cleared:
        description: Close open demotion issues when the default branch is green.
        type: boolean
      lookback-days:
        description: Lookback window of telemetry-schedule in days (1 to 90).
        default: "14"

permissions: {}

jobs:
  run-lanes:
    name: Run Lanes
    cache-mode: none
    permissions:
      actions: read
      checks: read
      contents: read
      id-token: write
      issues: write
      pull-requests: write
    uses: ${ciUses(".github/workflows/run-automation-lanes.yml")}
    with:
      lanes: \${{ format(' {0} ', vars.AUTOMATION_LANES) }}
    secrets:
${SECRETS.map((name) => `      ${name}: \${{ secrets.${name} }}`).join("\n")}
`;
}
