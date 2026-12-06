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

function renderCaller({ name, ifCondition, permissions, with: withMap, secrets }) {
  const ifLine = ifCondition ? `    if: ${ifCondition}\n` : "";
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
  return `permissions:\n  contents: read\njobs:\n  call:\n${ifLine}    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n    with:\n${withLines}\n${secretsBlock}`;
}

async function auditCaller(caller, { visibility = "public", selfHostedCi = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "factory-caller-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github", "runner-policy.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryOwner: "melodic-software",
        visibility,
        selfHostedCi,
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
    repositoryVisibility: visibility,
  });
}

test("factory-pr-pipeline-unblock.yml admits trigger-event and actions:read while failing closed on write escalation", async () => {
  const baseCaller = {
    name: "factory-pr-pipeline-unblock.yml",
    with: {
      runner: "ubuntu-24.04",
      "pr-number": "1",
      "max-rounds": "3",
      "trigger-event": "workflow_run",
      "pipeline-outcome": "fail",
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

  const validUnblockPermissions = {
    actions: "read",
    checks: "read",
    contents: "write",
    "id-token": "write",
    issues: "write",
    "pull-requests": "write",
  };
  for (const staleInput of ["head-sha", "base-ref", "stage"]) {
    assert.deepEqual(
      (
        await auditCaller({
          ...baseCaller,
          permissions: validUnblockPermissions,
          with: { ...baseCaller.with, [staleInput]: "stale" },
        })
      ).map(({ rule }) => rule),
      ["runner-target-contract"],
      `factory-pr-pipeline-unblock.yml rejects retired input ${staleInput}`,
    );
  }
});

test("factory-pr-pipeline-merge.yml rejects retired config-path and traceparent inputs", async () => {
  const baseCaller = {
    name: "factory-pr-pipeline-merge.yml",
    permissions: { contents: "read", "id-token": "write" },
    with: {
      runner: "ubuntu-24.04",
      "pr-number": "1",
      "head-sha": SHA,
      "pipeline-outcome": "pass",
      "broker-url": `\${{ vars.LANES_BROKER_URL }}`,
      "broker-audience": `\${{ vars.LANES_BROKER_AUDIENCE }}`,
    },
    secrets: {},
  };
  assert.deepEqual(await auditCaller(baseCaller), [], "valid merge caller audits clean");
  for (const staleInput of ["config-path", "traceparent"]) {
    assert.deepEqual(
      (
        await auditCaller({
          ...baseCaller,
          with: { ...baseCaller.with, [staleInput]: "stale" },
        })
      ).map(({ rule }) => rule),
      ["runner-target-contract"],
      `factory-pr-pipeline-merge.yml rejects retired input ${staleInput}`,
    );
  }
});

test("reconciled governed workflows admit live optional workflow_call inputs", async () => {
  const callers = [
    {
      name: "factory-checks.yml",
      permissions: { contents: "read", "pull-requests": "read" },
      with: {
        runner: "ubuntu-24.04",
        biome: "true",
        "biome-mode": "enforcing",
        "biome-include-plugins": "false",
        ruff: "true",
        "ruff-mode": "advisory",
        knip: "true",
        "knip-mode": "auto",
        vulture: "false",
        "vulture-mode": "advisory",
        "osv-scanner": "true",
        "osv-scanner-mode": "enforcing",
        "max-file-lines": "true",
        "max-file-lines-mode": "enforcing",
        "max-file-lines-strict-ratchet": "true",
        "factory-ratchets": "true",
        "factory-ratchets-mode": "enforcing",
      },
      secrets: {},
    },
    {
      name: "intake-label-needs-triage.yml",
      permissions: { issues: "write" },
      with: { runner: "ubuntu-24.04", "priority-field-id": "49622037" },
      secrets: {},
    },
    {
      name: "pr-automerge-dependabot.yml",
      permissions: { contents: "write", "pull-requests": "write" },
      with: {
        runner: "ubuntu-24.04",
        "publisher-allowlist": '["actions/*"]',
      },
      secrets: {},
    },
    {
      name: "pr-scan-dependencies.yml",
      permissions: { contents: "read" },
      with: {
        runner: "ubuntu-24.04",
        "fail-on-vuln": "true",
        "scan-args": "-r\n./",
        "allow-no-lockfiles": "false",
      },
      secrets: {},
    },
  ];
  for (const caller of callers) {
    assert.deepEqual(await auditCaller(caller), [], `${caller.name} optional inputs audit clean`);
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

test("factory-pr-pipeline.yml accepts decoupled same-repo guards and FACTORY_LANES_ENABLED conditions", async () => {
  const reviewsSecrets = {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.REVIEWS_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };
  const baseCaller = {
    name: "factory-pr-pipeline.yml",
    permissions: { contents: "read", "pull-requests": "write", issues: "write" },
    with: {
      "pr-number": "1",
      "head-sha": SHA,
      "base-ref": "main",
      role: "reviews",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
    secrets: reviewsSecrets,
  };

  const conditions = [
    [
      "decoupled same-repo and non-draft guard without CLAUDE_LANES_DISABLED",
      "github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft",
    ],
    [
      "canonical FACTORY_LANES_ENABLED and FACTORY_LANES_REPO_ENABLED guard",
      "github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft && vars.FACTORY_LANES_ENABLED == 'true' && vars.FACTORY_LANES_REPO_ENABLED == 'true'",
    ],
  ];

  for (const [label, ifCondition] of conditions) {
    assert.deepEqual(
      await auditCaller({
        ...baseCaller,
        ifCondition,
        with: { runner: "ubuntu-24.04", ...baseCaller.with },
      }),
      [],
      `public hosted: ${label}`,
    );
    assert.deepEqual(
      await auditCaller(
        {
          ...baseCaller,
          ifCondition,
          with: { runner: "melodic-ubuntu-24.04-x64", ...baseCaller.with },
        },
        { visibility: "private", selfHostedCi: true },
      ),
      [],
      `private managed fleet: ${label}`,
    );
  }
});
