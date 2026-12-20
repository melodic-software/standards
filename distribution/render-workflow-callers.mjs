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

function renderCodeqlScan({ workflowName, cron, languages, runner }) {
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
      languages: '${JSON.stringify(languages)}'
      force: \${{ inputs.force || false }}
`;
}

export const CALLER_SPECS = [
  {
    template: "codeql-scan",
    repository: ".github",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/dot-github.yml",
    componentName: "codeql-scan-dot-github",
    cron: "05 7 * * *",
    languages: ["actions", "javascript-typescript"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "agent-prompts",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/agent-prompts.yml",
    componentName: "codeql-scan-agent-prompts",
    cron: "10 7 * * *",
    languages: ["actions", "javascript-typescript"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "automation-console",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/automation-console.yml",
    componentName: "codeql-scan-automation-console",
    cron: "20 7 * * *",
    languages: ["actions", "javascript-typescript"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "ci-runner",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/ci-runner.yml",
    componentName: "codeql-scan-ci-runner",
    cron: "25 7 * * *",
    languages: ["actions", "go"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "claude-code-account-rotation",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/claude-code-account-rotation.yml",
    componentName: "codeql-scan-claude-code-account-rotation",
    cron: "30 7 * * *",
    languages: ["actions", "csharp", "javascript-typescript"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "claude-code-plugins",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/claude-code-plugins.yml",
    componentName: "codeql-scan-claude-code-plugins",
    cron: "35 7 * * *",
    languages: ["actions", "javascript-typescript", "python"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "pr-pipeline-sandbox",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/pr-pipeline-sandbox.yml",
    componentName: "codeql-scan-pr-pipeline-sandbox",
    cron: "40 7 * * *",
    languages: ["actions"],
    runner: "ubuntu-24.04",
  },
  {
    template: "codeql-scan",
    repository: "standards",
    workflowName: "Maintenance Scan CodeQL",
    sourcePath: "components/codeql-scan/targets/standards.yml",
    componentName: "codeql-scan",
    cron: "45 7 * * *",
    languages: ["actions", "javascript-typescript", "python"],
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
  "codeql-scan": renderCodeqlScan,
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
