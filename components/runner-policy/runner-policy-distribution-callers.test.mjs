import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parse } from "yaml";

import { auditRepository } from "./runner-policy.mjs";
import {
  createTestHarness,
  HISTORICAL_CONTRACTS,
  pathOf,
  REPINE_LANE_SHA_V0_22_0,
  REPINE_LANE_SHA_V0_22_1,
  REPINE_LANE_SHA_V0_22_2,
} from "./test-helpers.mjs";

const { audit, consumer, repository } = createTestHarness(test);

const TARGET_VISIBILITY = new Map([
  ["melodic-software/.github", "public"],
  ["melodic-software/agent-prompts", "public"],
  ["melodic-software/automation-console", "public"],
  ["melodic-software/ci-runner", "public"],
  ["melodic-software/ci-workflows", "public"],
  ["melodic-software/claude-code-account-rotation", "public"],
  ["melodic-software/claude-code-plugins", "public"],
  ["melodic-software/games", "public"],
  ["melodic-software/pr-pipeline-sandbox", "public"],
  ["melodic-software/standards", "public"],
  ["melodic-software/azure-iac", "private"],
  ["melodic-software/knowledge-corpus", "private"],
  ["melodic-software/songwriting", "private"],
  ["melodic-software/claude-code-proxy", "private"],
  ["melodic-software/control-hub", "private"],
  ["melodic-software/dotfiles", "private"],
  ["melodic-software/github-iac", "private"],
  ["melodic-software/provisioning", "private"],
]);

function isPublicTarget(target) {
  const visibility = TARGET_VISIBILITY.get(target);
  assert.ok(
    visibility,
    `${target} is a sync target with no recorded visibility; add it to TARGET_VISIBILITY (public until proven private)`,
  );
  return visibility === "public";
}

test("a governed caller of issue-triage-label at the wave tag is admitted", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/issue-triage-label.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const root = await repository({
    policyOverrides: {
      approvedReusableWorkflowContracts: {
        [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  triage:
    permissions:
      issues: write
    uses: ${reference}
    with:
      label: needs-triage
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("a governed caller of osv-scanner at the wave tag is admitted only when it clears the contents floor", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/osv-scanner.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const workflow = (permissions) => `permissions: read-all
jobs:
  osv-scanner:
    permissions:
${permissions}
    uses: ${reference}
`;
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
    },
  };
  const granted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read") },
  });
  assert.deepEqual(await audit(granted), []);
  const ungranted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      pull-requests: read") },
  });
  const findings = await audit(ungranted);
  assert.ok(
    findings.some(
      (finding) =>
        finding.rule === "runner-target-contract" &&
        /reusable workflow caller permissions.*contents/u.test(finding.message),
    ),
    `expected a contents floor finding, got ${JSON.stringify(findings)}`,
  );
});

test("a governed caller of zizmor at the wave tag is admitted only with the security-events grant", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/zizmor.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const workflow = (permissions) => `permissions: read-all
jobs:
  zizmor:
    permissions:
${permissions}
    uses: ${reference}
    with:
      paths: .
      fail-on-severity: high
`;
  const policyOverrides = {
    approvedReusableWorkflowContracts: {
      [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
    },
  };
  const granted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read\n      security-events: write") },
  });
  assert.deepEqual(await audit(granted), []);
  const ungranted = await repository({
    policyOverrides,
    workflows: { "ci.yml": workflow("      contents: read") },
  });
  const findings = await audit(ungranted);
  assert.deepEqual(
    findings.map((finding) => finding.rule),
    ["runner-target-contract"],
  );
  assert.ok(
    findings.some(
      (finding) =>
        finding.message ===
        'reusable workflow caller permissions.security-events must be exactly "write"',
    ),
  );
});

const OAUTH_SECRET_MAPPING = `CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`;
const WAVE_PATCH_TAG_CALLERS = [
  {
    reusable: "claude-review",
    job: "review",
    permissions: ["contents: read", "pull-requests: write", "id-token: write"],
    secrets: [OAUTH_SECRET_MAPPING],
  },
  {
    reusable: "claude-security-review",
    job: "security-review",
    permissions: ["contents: read", "pull-requests: write", "id-token: write"],
    secrets: [OAUTH_SECRET_MAPPING],
  },
  {
    reusable: "checks",
    job: "checks",
    permissions: ["contents: read", "pull-requests: read"],
  },
  {
    reusable: "issue-triage-label",
    job: "triage",
    permissions: ["issues: write"],
  },
  {
    reusable: "osv-scanner",
    job: "scan",
    permissions: ["contents: read"],
  },
  {
    reusable: "zizmor",
    job: "zizmor",
    permissions: ["contents: read", "security-events: write"],
  },
];

test("a governed caller of each reusable at the wave patch tag is admitted", async () => {
  let asserted = 0;
  for (const { reusable, job, permissions, secrets = [] } of WAVE_PATCH_TAG_CALLERS) {
    const reference = `melodic-software/ci-workflows/.github/workflows/${reusable}.yml@${REPINE_LANE_SHA_V0_22_1}`;
    const block = (keys, indent) => keys.map((key) => `${indent}${key}`).join("\n");
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  ${job}:
    permissions:
${block(permissions, "      ")}
    uses: ${reference}
${secrets.length > 0 ? `    secrets:\n${block(secrets, "      ")}\n` : ""}`,
      },
    });
    assert.deepEqual(await audit(root), [], `a governed caller of ${reusable} was not admitted`);
    asserted += 1;
  }
  assert.equal(asserted, 6);
});

test("a governed caller of each reusable at the convergence tag is admitted", async () => {
  let asserted = 0;
  for (const { reusable, job, permissions, secrets = [] } of WAVE_PATCH_TAG_CALLERS) {
    const reference = `melodic-software/ci-workflows/.github/workflows/${reusable}.yml@${REPINE_LANE_SHA_V0_22_2}`;
    const block = (keys, indent) => keys.map((key) => `${indent}${key}`).join("\n");
    const root = await repository({
      policyOverrides: {
        approvedReusableWorkflowContracts: {
          [pathOf(reference)]: HISTORICAL_CONTRACTS[reference],
        },
      },
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  ${job}:
    permissions:
${block(permissions, "      ")}
    uses: ${reference}
${secrets.length > 0 ? `    secrets:\n${block(secrets, "      ")}\n` : ""}`,
      },
    });
    assert.deepEqual(await audit(root), [], `a governed caller of ${reusable} was not admitted`);
    asserted += 1;
  }
  assert.equal(asserted, 6);
});

const readStandards = (file) => readFile(new URL(`../../${file}`, import.meta.url), "utf8");
const manifest = parse(await readStandards("distribution/sync-manifest.yml"));

function targetsManaging(component) {
  return Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
}

const WORKFLOW_CALLERS = Object.entries(manifest.components).flatMap(([component, { files }]) =>
  Object.entries(files ?? {})
    .filter(([, destination]) => destination.startsWith(".github/workflows/"))
    .map(([source, destination]) => ({ component, source, destination })),
);

test("every synced workflow caller audits clean", async () => {
  assert.ok(WORKFLOW_CALLERS.length > 0, "expected at least one synced workflow caller");
  for (const { source, destination } of WORKFLOW_CALLERS) {
    const root = await consumer({
      [destination.slice(destination.lastIndexOf("/") + 1)]: await readStandards(source),
    });
    assert.deepEqual(await auditRepository({ root }), [], source);
  }
});

test("every online link-check caller is managed for exactly the repository it names", () => {
  const components = Object.keys(manifest.components).filter((name) =>
    name.startsWith("lychee-online-"),
  );
  assert.ok(components.length > 0, "expected at least one lychee-online-<repo> component");
  for (const component of components) {
    assert.deepEqual(targetsManaging(component), [
      `melodic-software/${component.slice("lychee-online-".length)}`,
    ]);
  }
});

test("callers that name a runner go only to repositories of the visibility they were written for", () => {
  for (const { component } of WORKFLOW_CALLERS) {
    const privateOnly = component.includes("-fleet-") || component === "security-scan-caller";
    for (const target of targetsManaging(component)) {
      assert.equal(isPublicTarget(target), !privateOnly, `${component} on ${target}`);
    }
  }
});

test("the code scan that needs no paid feature goes to every private target", () => {
  assert.deepEqual(
    targetsManaging("security-scan-caller"),
    Object.keys(manifest.targets).filter((target) => !isPublicTarget(target)),
  );
});

test("standards' own copies of the synced callers match their sources", async () => {
  for (const [source, local] of [
    ["codeql-scan/maintenance-scan-codeql.yml", "maintenance-scan-codeql.yml"],
    ["pr-check-contract/pr-check-contract.yml", "pr-check-contract.yml"],
    ["pr-unblock/on-pull-request-unblock-canary.yml", "on-pull-request-unblock.yml"],
  ]) {
    assert.equal(
      await readStandards(`.github/workflows/${local}`),
      await readStandards(`components/${source}`),
      local,
    );
  }
});

test("every private target carries the shared AI automation callers", async () => {
  const automations = [
    ["pr-review-fleet-caller", "pr-review-fleet-version-bump-caller"],
    ["red-main-recovery-fleet-caller"],
    ["telemetry-schedule-fleet-caller"],
  ];
  const privateTargets = Object.entries(manifest.targets).filter(
    ([target]) => !isPublicTarget(target),
  );
  assert.ok(privateTargets.length > 0, "expected at least one private target");
  for (const [target, definition] of privateTargets) {
    const referenced = [
      ...(definition.managed ?? []),
      ...Object.keys(definition["locally-owned"] ?? {}),
    ];
    for (const alternatives of automations) {
      assert.ok(
        alternatives.some((component) => referenced.includes(component)),
        `${target} must manage or own one of ${alternatives.join(", ")}`,
      );
    }
  }
});
