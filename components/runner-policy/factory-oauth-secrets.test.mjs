import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { auditRepository } from "./runner-policy.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const BEFORE_SUNSET = "2026-12-31";
const AFTER_SUNSET = "2027-01-01";
const temporaryRoots = [];

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

function oauthOnlySecrets(rolePrefix) {
  return {
    CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.${rolePrefix}_CLAUDE_CODE_OAUTH_TOKEN }}`,
    FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN }}`,
  };
}

function multiProviderOAuthSecrets(rolePrefix) {
  return {
    ...oauthOnlySecrets(rolePrefix),
    CUSTOM_AGENT_TOKEN: `\${{ secrets.CUSTOM_AGENT_TOKEN }}`,
    GEMINI_API_KEY: `\${{ secrets.GEMINI_API_KEY }}`,
    OPENAI_API_KEY: `\${{ secrets.OPENAI_API_KEY }}`,
  };
}

function withClaudeApiKey(secrets, rolePrefix) {
  return {
    CLAUDE_API_KEY: `\${{ secrets.${rolePrefix}_CLAUDE_API_KEY }}`,
    ...secrets,
  };
}

const FACTORY_CALLERS = [
  {
    name: "factory-dossier.yml",
    rolePrefix: "AUTOMATIONS",
    permissions: { contents: "write", issues: "write" },
    with: {
      runner: "ubuntu-24.04",
      "issue-number": "1",
      "command-label": "needs-exploration",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
  {
    name: "factory-intake.yml",
    rolePrefix: "ISSUE_LANE",
    permissions: { contents: "read", issues: "write" },
    with: {
      runner: "ubuntu-24.04",
      "issue-number": "1",
      role: "issue-lane",
      "allowed-labels": "needs-human",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
  {
    name: "factory-pr-pipeline.yml",
    rolePrefix: "REVIEWS",
    permissions: { contents: "read", "pull-requests": "write", issues: "write" },
    with: {
      runner: "ubuntu-24.04",
      "pr-number": "1",
      "head-sha": SHA,
      "base-ref": "main",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
  {
    name: "factory-pr-pipeline-unblock.yml",
    rolePrefix: "AUTOMATIONS",
    permissions: {
      actions: "read",
      checks: "read",
      contents: "write",
      issues: "write",
      "pull-requests": "write",
    },
    with: {
      runner: "ubuntu-24.04",
      "pr-number": "1",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
  {
    name: "factory-sweep.yml",
    rolePrefix: "AUTOMATIONS",
    permissions: { contents: "write", issues: "read", "pull-requests": "write" },
    with: {
      runner: "ubuntu-24.04",
      "sweep-kind": "all",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
  {
    name: "factory-work.yml",
    rolePrefix: "AUTOMATIONS",
    permissions: {
      actions: "read",
      contents: "write",
      issues: "write",
      "pull-requests": "write",
    },
    with: {
      runner: "ubuntu-24.04",
      "issue-number": "1",
      "lane-transcript-public-key": `\${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}`,
    },
  },
];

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

async function auditCaller(caller, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "factory-oauth-secrets-"));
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
    today: BEFORE_SUNSET,
    ...options,
  });
}

test("thin factory-*.yml callers pass without CLAUDE_API_KEY in both OAuth-only and multi-provider OAuth shapes", async () => {
  for (const caller of FACTORY_CALLERS) {
    assert.deepEqual(
      await auditCaller({ ...caller, secrets: oauthOnlySecrets(caller.rolePrefix) }),
      [],
      `${caller.name} OAuth-only Claude secrets audit clean`,
    );
    assert.deepEqual(
      await auditCaller({ ...caller, secrets: multiProviderOAuthSecrets(caller.rolePrefix) }),
      [],
      `${caller.name} OAuth-only multi-provider secrets audit clean`,
    );
  }
});

test("thin factory-*.yml callers pass with CLAUDE_API_KEY before sunset and report switchover expiry after sunset", async () => {
  for (const caller of FACTORY_CALLERS) {
    const claudeWithKey = withClaudeApiKey(oauthOnlySecrets(caller.rolePrefix), caller.rolePrefix);
    const multiWithKey = withClaudeApiKey(
      multiProviderOAuthSecrets(caller.rolePrefix),
      caller.rolePrefix,
    );
    assert.deepEqual(
      await auditCaller({ ...caller, secrets: claudeWithKey }, { today: BEFORE_SUNSET }),
      [],
      `${caller.name} legacy Claude secrets pass before sunset`,
    );
    assert.deepEqual(
      await auditCaller({ ...caller, secrets: multiWithKey }, { today: BEFORE_SUNSET }),
      [],
      `${caller.name} legacy multi-provider secrets pass before sunset`,
    );
  }

  const sample = FACTORY_CALLERS[0];
  const expiredFindings = await auditCaller(
    { ...sample, secrets: oauthOnlySecrets(sample.rolePrefix) },
    { today: AFTER_SUNSET },
  );
  assert.deepEqual(
    expiredFindings.map(({ rule }) => rule),
    ["contract-switchover-expired"],
    "switchover expiry fires after the allowedSecretsUntil deadline",
  );
});

test("thin factory-*.yml callers fail closed on unauthorized, wrong-role, or incomplete secrets", async () => {
  for (const caller of FACTORY_CALLERS) {
    const oauth = oauthOnlySecrets(caller.rolePrefix);
    const wrongPrefix = caller.rolePrefix === "REVIEWS" ? "AUTOMATIONS" : "REVIEWS";
    const invalidCases = [
      [
        "unauthorized extra secret on OAuth-only set",
        { ...oauth, EXTRA_TOKEN: `\${{ secrets.EXTRA_TOKEN }}` },
      ],
      [
        "unauthorized extra secret on multi-provider OAuth set",
        {
          ...multiProviderOAuthSecrets(caller.rolePrefix),
          AUTO_MERGE_TOKEN: `\${{ secrets.AUTO_MERGE_TOKEN }}`,
        },
      ],
      [
        "wrong role prefix on CLAUDE_CODE_OAUTH_TOKEN",
        {
          ...oauth,
          CLAUDE_CODE_OAUTH_TOKEN: `\${{ secrets.${wrongPrefix}_CLAUDE_CODE_OAUTH_TOKEN }}`,
        },
      ],
      [
        "missing FALLBACK_CLAUDE_CODE_OAUTH_TOKEN",
        { CLAUDE_CODE_OAUTH_TOKEN: oauth.CLAUDE_CODE_OAUTH_TOKEN },
      ],
      ["empty secrets mapping", {}],
    ];
    for (const [label, secrets] of invalidCases) {
      assert.deepEqual(
        (await auditCaller({ ...caller, secrets })).map(({ rule }) => rule),
        ["runner-target-contract"],
        `${caller.name}: ${label}`,
      );
    }
  }
});
