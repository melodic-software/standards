#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");

function renderDependabotAutomerge({ workflowName, sourcePath, componentName, runner }) {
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
    uses: melodic-software/ci-workflows/.github/workflows/pr-automerge-dependabot.yml@main
    with:
      runner: ${runner}
`;
}

function renderCodeqlScan({ workflowName, cron, runner }) {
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
    uses: melodic-software/ci-workflows/.github/workflows/maintenance-scan-codeql.yml@main
    with:
      runner: ${runner}
      force: \${{ inputs.force || false }}
`;
}

function renderPrCheckContract({ workflowName, runner, cacheMode }) {
  const cacheModeLine = cacheMode ? `    cache-mode: ${cacheMode}\n` : "";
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
        uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/check-pr-contract@main
`;
}

function renderVersionBumpAutomerge({ runner, appSlug }, cacheModeLine) {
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
${cacheModeLine}    uses: melodic-software/ci-workflows/.github/workflows/pr-automerge-version-bump.yml@main
    with:
      runner: ${runner}
      pr-number: \${{ needs.resolve-review-trigger.outputs.pr-number }}
      app-slug: ${appSlug}
`;
}

function renderPrUnblock({ workflowName, verifyRunner, agentRunner, controlRunner, cacheMode }) {
  const cacheModeLine = cacheMode ? `    cache-mode: ${cacheMode}\n` : "";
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
  verify-trigger:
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
${cacheModeLine}    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main
    with:
      runner: ${verifyRunner}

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
    uses: melodic-software/ci-workflows/.github/workflows/unblock-pull-request.yml@main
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
}) {
  const cacheModeLine = cacheMode ? `    cache-mode: ${cacheMode}\n` : "";
  const automergeJob = versionBumpAutomerge
    ? renderVersionBumpAutomerge(versionBumpAutomerge, cacheModeLine)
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
  verify-trigger:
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
${cacheModeLine}    uses: melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main
    with:
      runner: ${verifyRunner}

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
        uses: melodic-software/ci-workflows/.github/actions/resolve-pr-review-trigger@main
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
    uses: melodic-software/ci-workflows/.github/workflows/review-pull-request.yml@main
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

export const CALLER_SPECS = [
  {
    template: "codeql-scan",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/maintenance-scan-codeql.yml",
    componentName: "codeql-scan",
    cron: "17 7 * * *",
    runner: "ubuntu-24.04",
  },
  {
    template: "dependabot-automerge",
    variant: "hosted",
    workflowName: "PR Automerge Dependabot Hosted",
    sourcePath: "components/dependabot-automerge/dependabot-automerge.yml",
    componentName: "dependabot-automerge-caller",
    runner: "ubuntu-slim",
  },
  {
    template: "dependabot-automerge",
    variant: "fleet",
    workflowName: "PR Automerge Dependabot",
    sourcePath: "components/dependabot-automerge/dependabot-automerge-fleet.yml",
    componentName: "dependabot-automerge-fleet-caller",
    runner: "melodic-ubuntu-24.04-x64",
  },
  {
    template: "pr-check-contract",
    variant: "hosted",
    workflowName: "PR Check Contract",
    sourcePath: "components/pr-check-contract/pr-check-contract.yml",
    componentName: "pr-check-contract-caller",
    runner: "ubuntu-slim",
    cacheMode: "none",
  },
  {
    template: "pr-check-contract",
    variant: "fleet",
    workflowName: "PR Check Contract",
    sourcePath: "components/pr-check-contract/pr-check-contract-fleet.yml",
    componentName: "pr-check-contract-fleet-caller",
    runner: "melodic-ubuntu-24.04-x64",
  },
  {
    template: "pr-review",
    variant: "hosted",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review.yml",
    componentName: "pr-review-caller",
    verifyRunner: "ubuntu-slim",
    resolveRunner: "ubuntu-slim",
    agentRunner: "ubuntu-24.04",
    controlRunner: "ubuntu-slim",
    cacheMode: "none",
  },
  {
    template: "pr-review",
    variant: "fleet",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-fleet.yml",
    componentName: "pr-review-fleet-caller",
    verifyRunner: "melodic-ubuntu-24.04-x64",
    resolveRunner: "melodic-ubuntu-24.04-x64",
    agentRunner: "melodic-review-ubuntu-24.04-x64",
    controlRunner: "ubuntu-slim",
  },
  {
    template: "pr-review",
    variant: "fleet-version-bump",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-fleet-version-bump.yml",
    componentName: "pr-review-fleet-version-bump-caller",
    verifyRunner: "melodic-ubuntu-24.04-x64",
    resolveRunner: "melodic-ubuntu-24.04-x64",
    agentRunner: "melodic-review-ubuntu-24.04-x64",
    controlRunner: "ubuntu-slim",
    versionBumpAutomerge: {
      runner: "melodic-ubuntu-24.04-x64",
      appSlug: "melodic-ai",
    },
  },
  {
    template: "pr-review",
    variant: "hosted-version-bump",
    workflowName: "On Pull Request Review",
    sourcePath: "components/pr-review/on-pull-request-review-version-bump.yml",
    componentName: "pr-review-version-bump-caller",
    verifyRunner: "ubuntu-slim",
    resolveRunner: "ubuntu-slim",
    agentRunner: "ubuntu-24.04",
    controlRunner: "ubuntu-slim",
    cacheMode: "none",
    versionBumpAutomerge: {
      runner: "ubuntu-slim",
      appSlug: "melodic-ai",
    },
  },
  {
    template: "pr-review",
    variant: "standards",
    workflowName: "On Pull Request Review",
    sourcePath: ".github/workflows/on-pull-request-review.yml",
    verifyRunner: "ubuntu-slim",
    resolveRunner: "ubuntu-slim",
    agentRunner: "ubuntu-24.04",
    controlRunner: "ubuntu-slim",
    cacheMode: "none",
    versionBumpAutomerge: {
      runner: "ubuntu-slim",
      appSlug: "melodic-standards-sync",
    },
  },
  {
    template: "pr-unblock",
    variant: "hosted",
    workflowName: "On Pull Request Unblock",
    sourcePath: "components/pr-unblock/on-pull-request-unblock.yml",
    componentName: "pr-unblock-caller",
    verifyRunner: "ubuntu-slim",
    agentRunner: "ubuntu-24.04",
    controlRunner: "ubuntu-slim",
    cacheMode: "none",
  },
];

const RENDERERS = {
  "codeql-scan": renderCodeqlScan,
  "dependabot-automerge": renderDependabotAutomerge,
  "pr-check-contract": renderPrCheckContract,
  "pr-review": renderPrReview,
  "pr-unblock": renderPrUnblock,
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
