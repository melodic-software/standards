import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { auditRepository, ConfigurationError } from "./dependabot-policy.mjs";

const temporaryRoots = [];

export const COOLDOWN = "    cooldown:\n      default-days: 7\n      semver-major-days: 7\n";

export const CONFORMANT = `  - package-ecosystem: npm
    directory: /
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
${COOLDOWN}    groups:
      npm-minor-patch:
        update-types:
          - minor
          - patch
`;

export const ACTIONS_ENTRY = `  - package-ecosystem: github-actions
    directory: /
    labels: ["dependencies"]
    open-pull-requests-limit: 5
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
      exclude:
        - "melodic-software/*"
        - "actions/*"
        - "github/*"
        - "dependabot/*"
        - "microsoft/*"
        - "azure/*"
        - "anthropics/*"
        - "google/*"
        - "google-github-actions/*"
        - "openai/*"
    groups:
      platform-actions:
        patterns:
          - "melodic-software/*"
          - "actions/*"
          - "github/*"
          - "dependabot/*"
          - "microsoft/*"
          - "azure/*"
          - "anthropics/*"
          - "google/*"
          - "google-github-actions/*"
          - "openai/*"
        update-types:
          - minor
          - patch
      ecosystem-actions:
        patterns:
          - "astral-sh/*"
          - "docker/*"
          - "pulumi/*"
          - "tailscale/*"
        update-types:
          - minor
          - patch
      github-actions:
        patterns:
          - "*"
`;

export function actionsEntry(interval) {
  return ACTIONS_ENTRY.replace("interval: weekly", `interval: ${interval}`);
}

export function dependabot(entries) {
  return `version: 2\nupdates:\n${entries}`;
}

export async function repository({ config, dependabotYaml, lockedActions } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "dependabot-policy-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, ".github"), { recursive: true });
  if (dependabotYaml !== undefined) {
    await writeFile(path.join(root, ".github", "dependabot.yml"), dependabotYaml);
  }
  if (lockedActions !== undefined) {
    await mkdir(path.join(root, ".github", "workflows"));
    await writeFile(
      path.join(root, ".github", "workflows", "actions.lock"),
      JSON.stringify({ workflows: { ".github/workflows/ci.yml": lockedActions } }),
    );
  }
  if (config !== undefined) {
    await writeFile(
      path.join(root, ".github", "dependabot-policy.json"),
      typeof config === "string" ? config : `${JSON.stringify(config, null, 2)}\n`,
    );
  }
  return root;
}

export async function auditEntries(entries, config) {
  return auditRepository({
    root: await repository({ dependabotYaml: dependabot(entries), config }),
  });
}

export const exception = (entry, waiver) => ({
  schemaVersion: 1,
  exceptions: { [entry]: waiver },
});

export const configurationError =
  (text = "") =>
  (error) =>
    error instanceof ConfigurationError && error.message.includes(text);

export function rules(findings) {
  return findings.map((item) => `${item.entry ?? item.file}:${item.rule}`).sort();
}

export function withCooldown(extra, entry = CONFORMANT) {
  return entry.replace(/ {4}cooldown:\n(?: {6}.*\n)+/u, (block) => `${block}${extra}`);
}

test.after(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { force: true, recursive: true })));
});

function updateClasses() {
  return {
    cooldownDays: { own: 0, patch: 3, minor: 3, major: 7 },
    fastTrack: {
      reviewed: "2026-11-11",
      basis: "test",
      "github-actions": ["anthropics/*"],
      own: ["melodic-software/*"],
    },
  };
}

function minimalTrustTiers() {
  return {
    own: {
      cooldownDays: 0,
      autoMergeUpdates: ["patch", "minor", "zero-minor"],
      majorGate: "ai-review",
      skipAiReview: true,
      reviewed: "2026-12-20",
      basis: "test",
      ecosystems: { "github-actions": ["melodic-software/*"] },
    },
    platform: {
      cooldownDays: 0,
      autoMergeUpdates: ["patch", "minor", "zero-minor"],
      majorGate: "ai-review",
      skipAiReview: true,
      reviewed: "2026-12-20",
      basis: "test",
      ecosystems: {
        "github-actions": [
          "actions/*",
          "github/*",
          "dependabot/*",
          "microsoft/*",
          "azure/*",
          "anthropics/*",
          "google/*",
          "google-github-actions/*",
          "openai/*",
        ],
        npm: ["@azure/*"],
      },
    },
    ecosystem: {
      autoMergeUpdates: ["patch", "minor", "zero-minor"],
      majorGate: "ai-review",
      skipAiReview: true,
      reviewed: "2026-12-20",
      basis: "test",
      ecosystems: { npm: ["zod"] },
    },
    community: {
      autoMergeUpdates: [],
      nonMajorGate: "ai-review",
      majorGate: "ai-review",
      skipAiReview: false,
      reviewed: "2026-12-20",
      basis: "test",
    },
  };
}

export function minimalPolicy() {
  return {
    schemaVersion: 3,
    scheduleInterval: "weekly",
    cooldownMinimumDays: 3,
    ...updateClasses(),
    maxOpenPullRequests: 5,
    requireGroups: true,
    trustTiers: minimalTrustTiers(),
    autoMerge: {
      ecosystems: ["github-actions"],
      reviewOnly: [],
      excludeSemverMajor: true,
      requiredCheck: "CI Status",
    },
  };
}

export async function auditWithPolicy(policy, entries = CONFORMANT, config) {
  const root = await repository({ dependabotYaml: dependabot(entries), config });
  const policyPath = path.join(root, "policy.json");
  await writeFile(policyPath, JSON.stringify(policy));
  return auditRepository({ root, policyPath });
}
