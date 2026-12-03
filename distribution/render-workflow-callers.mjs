#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");

function renderClaudeReview({ workflowName, sourcePath, componentName, runner }) {
  const runnerLine = runner ? `\n      runner: ${runner}` : "";
  return `name: ${workflowName}

# SYNC-MANAGED FILE — DO NOT EDIT IN THE CONSUMING REPOSITORY.
# Source of truth: melodic-software/standards,
# ${sourcePath} (the \`${componentName}\`
# component in distribution/sync-manifest.yml). Downstream edits are
# overwritten by the next sync PR; change the component upstream, or move the
# component to \`locally-owned\` in the manifest to customize.

on:
  pull_request:
    # \`synchronize\`: GitHub runs no pull_request workflow while a PR conflicts with its base.
    # https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request
    types: [opened, synchronize, ready_for_review, reopened]

# A called workflow can only downgrade the caller's grant, never elevate it.
# https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows
permissions:
  contents: read

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  pr-review:
    name: PR Review
    if: github.event.pull_request.draft == false
    permissions:
      actions: read # check-key-credit reads its marker; the status job reads this workflow's runs
      checks: read # the status job reads its earlier runs' cost notices
      contents: read
      issues: read # closingIssuesReferences in private repositories
      pull-requests: write # the review, its inline comments, the lane's marker comment and the hold label
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml@main
    with:
      lane: code
      publish: comments${runnerLine}
      # 288071998 is melodic-ai[bot], the org's version-bump app; its bump pull requests
      # are reviewed in every repository. A repository adds another bot with the variable.
      allowed-bot-sender-ids: \${{ vars.AUTOMATION_LANES_APP_SENDER_ID && format('288071998,{0}', vars.AUTOMATION_LANES_APP_SENDER_ID) || '288071998' }}
      allowed-author-ids: "153232337"
    secrets:
      CLAUDE_API_KEY: \${{ secrets.REVIEWS_CLAUDE_API_KEY }}
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

function renderClaudeSecurityReview({ workflowName, sourcePath, componentName, runner }) {
  const runnerLine = runner ? `\n      runner: ${runner}` : "";
  return `name: ${workflowName}

# SYNC-MANAGED FILE — DO NOT EDIT IN THE CONSUMING REPOSITORY.
# Source of truth: melodic-software/standards,
# ${sourcePath} (the
# \`${componentName}\` component in distribution/sync-manifest.yml).
# Downstream edits are overwritten by the next sync PR; change the component
# upstream, or move the component to \`locally-owned\` in the manifest to
# customize.

# No workflow-level \`paths:\`/\`paths-ignore:\`: a required check whose workflow is skipped stays Pending.
# https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
on:
  pull_request:
    # \`synchronize\`: GitHub runs no pull_request workflow while a PR conflicts with its base.
    # https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request
    types: [opened, synchronize, ready_for_review, reopened]

permissions:
  contents: read

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  pr-review-security:
    name: PR Review Security
    if: github.event.pull_request.draft == false
    permissions:
      actions: read # check-key-credit reads its marker; the status job reads this workflow's runs
      checks: read # the status job reads its earlier runs' cost notices
      contents: read
      issues: read # closingIssuesReferences in private repositories
      pull-requests: write # the review, its inline comments, the lane's marker comment and the hold label
    uses: melodic-software/ci-workflows/.github/workflows/pr-review-cli.yml@main
    with:
      lane: security
      publish: comments${runnerLine}
      # 288071998 is melodic-ai[bot], the org's version-bump app; its bump pull requests
      # are reviewed in every repository. A repository adds another bot with the variable.
      allowed-bot-sender-ids: \${{ vars.AUTOMATION_LANES_APP_SENDER_ID && format('288071998,{0}', vars.AUTOMATION_LANES_APP_SENDER_ID) || '288071998' }}
    secrets:
      CLAUDE_API_KEY: \${{ secrets.REVIEWS_CLAUDE_API_KEY }}
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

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
    permissions:
      contents: write # enablePullRequestAutoMerge requires it.
      pull-requests: write # Arm or disarm auto-merge; list the PR's commits.
    uses: melodic-software/ci-workflows/.github/workflows/pr-automerge-dependabot.yml@main
    with:
      runner: ${runner}
`;
}

function renderManagedFilesGuard({ workflowName, sourcePath, componentName, runsOn }) {
  return `name: ${workflowName}

# SYNC-MANAGED FILE: DO NOT EDIT IN THE CONSUMING REPOSITORY.
# Source of truth: melodic-software/standards,
# ${sourcePath} (the \`${componentName}\`
# component in distribution/sync-manifest.yml). Downstream edits are
# overwritten by the next sync PR; change the component upstream, or move the
# component to \`locally-owned\` in the manifest to customize.

on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  pull-requests: read # the action reads the pull request's changed files from the pulls API

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  pr-check-managed-files:
    name: PR Check Managed Files
    runs-on: ${runsOn}
    timeout-minutes: 10
    steps:
      - name: Guard managed files
        uses: melodic-software/ci-workflows/.github/actions/check-managed-files@main
        with:
          standards-ref: main
`;
}

export const CALLER_SPECS = [
  {
    template: "claude-review",
    variant: "fleet",
    workflowName: "PR Review",
    sourcePath: "components/claude-lanes/claude-review.yml",
    componentName: "claude-review-caller",
    runner: "melodic-review-ubuntu-24.04-x64",
  },
  {
    template: "claude-review",
    variant: "hosted",
    workflowName: "PR Review Hosted",
    sourcePath: "components/claude-lanes-hosted/claude-review.yml",
    componentName: "claude-review-hosted-caller",
    runner: null,
  },
  {
    template: "claude-security-review",
    variant: "fleet",
    workflowName: "PR Review Security",
    sourcePath: "components/claude-lanes/claude-security-review.yml",
    componentName: "claude-security-review-caller",
    runner: "melodic-review-ubuntu-24.04-x64",
  },
  {
    template: "claude-security-review",
    variant: "hosted",
    workflowName: "PR Review Security Hosted",
    sourcePath: "components/claude-lanes-hosted/claude-security-review.yml",
    componentName: "claude-security-review-hosted-caller",
    runner: null,
  },
  {
    template: "dependabot-automerge",
    variant: "hosted",
    workflowName: "PR Automerge Dependabot Hosted",
    sourcePath: "components/dependabot-automerge/dependabot-automerge.yml",
    componentName: "dependabot-automerge-caller",
    runner: "ubuntu-24.04",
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
    template: "managed-files-guard",
    variant: "hosted",
    workflowName: "PR Check Managed Files Hosted",
    sourcePath: "components/managed-files-guard/managed-files-guard.yml",
    componentName: "managed-files-guard-caller",
    runsOn: "ubuntu-24.04",
  },
  {
    template: "managed-files-guard",
    variant: "fleet",
    workflowName: "PR Check Managed Files",
    sourcePath: "components/managed-files-guard/managed-files-guard-fleet.yml",
    componentName: "managed-files-guard-fleet-caller",
    runsOn: "melodic-ubuntu-24.04-x64",
  },
];

const RENDERERS = {
  "claude-review": renderClaudeReview,
  "claude-security-review": renderClaudeSecurityReview,
  "dependabot-automerge": renderDependabotAutomerge,
  "managed-files-guard": renderManagedFilesGuard,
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
      await writeFile(path.join(ROOT, relative), text);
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
      `workflow-callers: all ${Object.keys(outputs).length} hosted/fleet callers match their parameterized templates\n`,
    );
  } else {
    process.stderr.write(`usage: render-workflow-callers.mjs [check|write], got ${mode}\n`);
    process.exit(2);
  }
}
