import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { auditRepository } from "./runner-policy.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const AUTOMATIONS_SECRETS = {
  CLAUDE_API_KEY: `\${{ secrets.AUTOMATIONS_CLAUDE_API_KEY }}`,
  CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.AUTOMATIONS_CLAUDE_CODE_OAUTH_TOKEN }}`,
  FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
};
const temporaryRoots = [];

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

function renderCaller({ name, permissions, with: withMap, secrets }) {
  const permsLines = Object.entries(permissions)
    .map(([k, v]) => `      ${k}: ${v}`)
    .join("\n");
  const withLines = Object.entries(withMap)
    .map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)
    .join("\n");
  const secretsBlock =
    Object.keys(secrets).length > 0
      ? `    secrets:\n${Object.entries(secrets)
          .map(([k, v]) => `      ${k}: ${v}`)
          .join("\n")}\n`
      : "";
  return `permissions:\n  contents: read\njobs:\n  call:\n    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n    with:\n${withLines}\n${secretsBlock}`;
}

async function auditCaller(caller) {
  const root = await mkdtemp(path.join(tmpdir(), "factory-caller-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility: "public",
        selfHostedCi: false,
        exceptions: {},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(path.join(root, ".github", "workflows", "caller.yml"), renderCaller(caller));
  return auditRepository({
    root,
    githubRepository: "melodic-software/claude-code-plugins",
    repositoryVisibility: "public",
  });
}

test("factory-pr-pipeline-unblock.yml admits trigger-event and actions:read while failing closed on write escalation", async () => {
  const baseCaller = {
    name: "factory-pr-pipeline-unblock.yml",
    with: {
      runner: "ubuntu-24.04",
      "pr-number": "1",
      "head-sha": SHA,
      "base-ref": "main",
      "trigger-event": "workflow_run",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
    secrets: AUTOMATIONS_SECRETS,
  };

  for (const [label, permissions] of [
    [
      "actions:read without id-token:write",
      {
        actions: "read",
        checks: "read",
        contents: "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "actions:read with id-token:write",
      {
        actions: "read",
        checks: "read",
        contents: "write",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "transitional caller without actions:read",
      { checks: "read", contents: "write", issues: "write", "pull-requests": "write" },
    ],
    [
      "transitional OIDC caller without actions:read",
      {
        checks: "read",
        contents: "write",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
  ]) {
    assert.deepEqual(await auditCaller({ ...baseCaller, permissions }), [], label);
  }

  for (const [label, permissions] of [
    [
      "actions:write fails closed",
      {
        actions: "write",
        checks: "read",
        contents: "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "checks:write fails closed",
      {
        actions: "read",
        checks: "write",
        contents: "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "contents:read fails closed",
      {
        actions: "read",
        checks: "read",
        contents: "read",
        issues: "write",
        "pull-requests": "write",
      },
    ],
  ]) {
    assert.deepEqual(
      (await auditCaller({ ...baseCaller, permissions })).map(({ rule }) => rule),
      ["runner-target-contract"],
      label,
    );
  }
});

test("factory-work.yml admits actions:read for CONWIP checks while failing closed on write escalation", async () => {
  const baseCaller = {
    name: "factory-work.yml",
    with: {
      runner: "ubuntu-24.04",
      "issue-number": "1",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
    secrets: AUTOMATIONS_SECRETS,
  };

  for (const [label, permissions] of [
    [
      "actions:read without id-token:write",
      { actions: "read", contents: "write", issues: "write", "pull-requests": "write" },
    ],
    [
      "actions:read with id-token:write",
      {
        actions: "read",
        contents: "write",
        "id-token": "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "transitional caller without actions:read",
      { contents: "write", issues: "write", "pull-requests": "write" },
    ],
    [
      "transitional OIDC caller without actions:read",
      { contents: "write", "id-token": "write", issues: "write", "pull-requests": "write" },
    ],
  ]) {
    assert.deepEqual(await auditCaller({ ...baseCaller, permissions }), [], label);
  }

  for (const [label, permissions] of [
    [
      "actions:write fails closed",
      { actions: "write", contents: "write", issues: "write", "pull-requests": "write" },
    ],
    [
      "unexpected checks:read fails closed",
      {
        actions: "read",
        checks: "read",
        contents: "write",
        issues: "write",
        "pull-requests": "write",
      },
    ],
    [
      "contents:read fails closed",
      { actions: "read", contents: "read", issues: "write", "pull-requests": "write" },
    ],
  ]) {
    assert.deepEqual(
      (await auditCaller({ ...baseCaller, permissions })).map(({ rule }) => rule),
      ["runner-target-contract"],
      label,
    );
  }
});
