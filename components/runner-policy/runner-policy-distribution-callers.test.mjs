import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parse } from "yaml";

import { auditRepository } from "./runner-policy.mjs";
import {
  createTestHarness,
  FLEET_LABEL,
  HISTORICAL_CONTRACTS,
  pathOf,
  REPINE_LANE_SHA_V0_22_0,
  REPINE_LANE_SHA_V0_22_1,
  REPINE_LANE_SHA_V0_22_2,
} from "./test-helpers.mjs";

const { audit, consumerCarrying, repository } = createTestHarness(test);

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
  ["melodic-software/medley", "private"],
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
      runner: ${FLEET_LABEL}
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
    with:
      runner: ${FLEET_LABEL}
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
      runner: ${FLEET_LABEL}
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
  assert.deepEqual(findings.map((finding) => finding.rule).sort(), [
    "hosted-exception-required",
    "raw-self-hosted-label",
    "runner-target-contract",
  ]);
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
    with:
      runner: ${FLEET_LABEL}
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
    with:
      runner: ${FLEET_LABEL}
${secrets.length > 0 ? `    secrets:\n${block(secrets, "      ")}\n` : ""}`,
      },
    });
    assert.deepEqual(await audit(root), [], `a governed caller of ${reusable} was not admitted`);
    asserted += 1;
  }
  assert.equal(asserted, 6);
});

async function syncedWorkflowCaller(component) {
  const manifest = parse(
    await readFile(new URL("../../distribution/sync-manifest.yml", import.meta.url), "utf8"),
  );
  const sources = Object.keys(manifest.components[component]?.files ?? {});
  assert.equal(sources.length, 1, `expected ${component} to ship exactly one file`);
  const body = await readFile(new URL(`../../${sources[0]}`, import.meta.url), "utf8");
  return { component, source: sources[0], body, manifest };
}

test("every online link-check caller audits clean on every target that manages it", async () => {
  const manifest = parse(
    await readFile(new URL("../../distribution/sync-manifest.yml", import.meta.url), "utf8"),
  );
  const components = Object.keys(manifest.components).filter((name) =>
    name.startsWith("lychee-online-"),
  );
  assert.ok(components.length > 0, "expected at least one lychee-online-<repo> component");
  for (const component of components) {
    const sources = Object.keys(manifest.components[component].files);
    assert.equal(sources.length, 1, `expected ${component} to ship exactly one file`);
    const body = await readFile(new URL(`../../${sources[0]}`, import.meta.url), "utf8");
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.deepEqual(
      managedTargets,
      [`melodic-software/${component.slice("lychee-online-".length)}`],
      `${component} must be managed for exactly the repository it names`,
    );
    for (const target of managedTargets) {
      const visibility = isPublicTarget(target) ? "public" : "private";
      const root = await consumerCarrying({ body, visibility, selfHostedCi: false });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${sources[0]} is managed for ${target} (${visibility}) but does not audit clean there`,
      );
    }
  }
});

test("the hosted dependabot-automerge caller audits clean on every public target and is rejected on an enrolled private consumer", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller(
    "dependabot-automerge-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
    const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (public) but does not audit clean there`,
    );
  }
  const privateRoot = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
  const findings = await auditRepository({
    root: privateRoot,
    githubRepository: "melodic-software/dotfiles",
  });
  assert.ok(
    findings.length > 0,
    `${source} must not audit clean without an exception on an enrolled private consumer`,
  );
});

test("the fleet-routed dependabot-automerge caller audits clean on every private target and is rejected on a public consumer", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller(
    "dependabot-automerge-fleet-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.ok(managedTargets.length > 0, `expected at least one target to manage ${component}`);
  for (const target of managedTargets) {
    assert.ok(!isPublicTarget(target), `${source} is managed for ${target}, which is public`);
    const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (private, enrolled) but does not audit clean there`,
    );
  }
  const publicRoot = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
  const rules = new Set(
    (
      await auditRepository({
        root: publicRoot,
        githubRepository: "melodic-software/claude-code-account-rotation",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"), `${source} is expected to be private-only`);
});

test("the generic codeql-scan caller audits clean on every public target, matches standards' local copy, and is rejected on private repos", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller("codeql-scan");
  const legacyPerTarget = Object.keys(manifest.components).filter((name) =>
    name.startsWith("codeql-scan-"),
  );
  assert.deepEqual(legacyPerTarget, [], "per-repo codeql-scan-* components must stay retired");
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.equal(managedTargets.length, 8);
  for (const target of managedTargets) {
    assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
    const root = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (public) but does not audit clean there`,
    );
  }
  const standardsLocal = await readFile(
    new URL("../../.github/workflows/maintenance-scan-codeql.yml", import.meta.url),
    "utf8",
  );
  assert.equal(
    standardsLocal,
    body,
    "standards/.github/workflows/maintenance-scan-codeql.yml must match components/codeql-scan/maintenance-scan-codeql.yml",
  );
  const standardsRoot = await consumerCarrying({
    body,
    visibility: "public",
    selfHostedCi: false,
  });
  assert.deepEqual(
    await auditRepository({ root: standardsRoot, githubRepository: "melodic-software/standards" }),
    [],
    `${source} must audit clean on melodic-software/standards`,
  );
  const privateRoot = await consumerCarrying({
    body,
    visibility: "private",
    selfHostedCi: true,
  });
  const privateFindings = await auditRepository({
    root: privateRoot,
    githubRepository: "melodic-software/medley",
  });
  assert.ok(
    privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
    "codeql-scan caller must fail closed with hosted-exception-required on private repos under $0 billing policy",
  );
});

test("the security-scan caller goes to every private target and audits clean there", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller("security-scan-caller");
  const targets = Object.entries(manifest.targets);
  const privateTargets = targets.map(([target]) => target).filter((name) => !isPublicTarget(name));
  assert.deepEqual(
    targets
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target),
    privateTargets,
  );
  for (const target of privateTargets) {
    const root = await consumerCarrying({ body, visibility: "private", selfHostedCi: true });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} does not audit clean on ${target}`,
    );
  }
});

test("the hosted pr-check-contract callers audit clean on every public target, match standards' local canary copy, and are rejected on private repos", async () => {
  for (const [componentName, expectedCount] of [
    ["pr-check-contract-caller", 6],
    ["pr-check-contract-canary-caller", 2],
  ]) {
    const { component, source, body, manifest } = await syncedWorkflowCaller(componentName);
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.equal(managedTargets.length, expectedCount, componentName);
    for (const target of managedTargets) {
      assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
      const root = await consumerCarrying({
        body,
        visibility: "public",
        selfHostedCi: false,
        filename: "pr-check-contract.yml",
      });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} is managed for ${target} (public) but does not audit clean there`,
      );
    }
    const privateRoot = await consumerCarrying({
      body,
      visibility: "private",
      selfHostedCi: true,
      filename: "pr-check-contract.yml",
    });
    const privateFindings = await auditRepository({
      root: privateRoot,
      githubRepository: "melodic-software/medley",
    });
    assert.ok(
      privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
      `${source} must fail closed on enrolled private repos`,
    );
  }
  const canary = await syncedWorkflowCaller("pr-check-contract-canary-caller");
  const standardsLocal = await readFile(
    new URL("../../.github/workflows/pr-check-contract.yml", import.meta.url),
    "utf8",
  );
  assert.equal(
    standardsLocal,
    canary.body,
    "standards/.github/workflows/pr-check-contract.yml must match components/pr-check-contract/pr-check-contract-canary.yml",
  );
});

test("the fleet pr-check-contract caller audits clean on every private target with its local-routing grant and is rejected on public repos", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller(
    "pr-check-contract-fleet-caller",
  );
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  assert.equal(managedTargets.length, 8);
  const localRoutingGrants = {
    ".github/workflows/pr-check-contract.yml#pr-check-contract": {
      justification: "PR contract check posts status comment on fleet runner.",
      permissions: { contents: "read", "pull-requests": "write" },
    },
  };
  for (const target of managedTargets) {
    assert.ok(!isPublicTarget(target), `${source} is managed for ${target}, which is public`);
    const root = await consumerCarrying({
      body,
      visibility: "private",
      selfHostedCi: true,
      filename: "pr-check-contract.yml",
      localRoutingGrants,
    });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${source} is managed for ${target} (private, enrolled) but does not audit clean with its local-routing grant`,
    );
  }
  const publicRoot = await consumerCarrying({
    body,
    visibility: "public",
    selfHostedCi: false,
    filename: "pr-check-contract.yml",
  });
  const rules = new Set(
    (
      await auditRepository({
        root: publicRoot,
        githubRepository: "melodic-software/claude-code-plugins",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"), `${source} must be private-only`);
});

test("the hosted pr-review callers audit clean on every public target and are rejected on private repos", async () => {
  for (const [componentName, expectedCount] of [
    ["pr-review-caller", 4],
    ["pr-review-canary-caller", 2],
    ["pr-review-version-bump-caller", 1],
  ]) {
    const { component, source, body, manifest } = await syncedWorkflowCaller(componentName);
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.equal(
      managedTargets.length,
      expectedCount,
      `expected ${componentName} to manage ${expectedCount} targets, got ${JSON.stringify(managedTargets)}`,
    );
    for (const target of managedTargets) {
      assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
      const root = await consumerCarrying({
        body,
        visibility: "public",
        selfHostedCi: false,
        filename: "on-pull-request-review.yml",
      });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} is managed for ${target} (public) but does not audit clean there`,
      );
    }
    const privateRoot = await consumerCarrying({
      body,
      visibility: "private",
      selfHostedCi: true,
      filename: "on-pull-request-review.yml",
    });
    const privateFindings = await auditRepository({
      root: privateRoot,
      githubRepository: "melodic-software/medley",
    });
    assert.ok(
      privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
      `${source} must fail closed on enrolled private repos`,
    );
  }
  const standardsLocal = await readFile(
    new URL("../../.github/workflows/on-pull-request-review.yml", import.meta.url),
    "utf8",
  );
  const standardsRoot = await consumerCarrying({
    body: standardsLocal,
    visibility: "public",
    selfHostedCi: false,
    filename: "on-pull-request-review.yml",
  });
  assert.deepEqual(
    await auditRepository({ root: standardsRoot, githubRepository: "melodic-software/standards" }),
    [],
    "standards/.github/workflows/on-pull-request-review.yml must audit clean on melodic-software/standards",
  );
});

test("the fleet pr-review callers audit clean on every private target, with no exception and are rejected on public repos", async () => {
  for (const [componentName, expectedCount] of [
    ["pr-review-fleet-caller", 4],
    ["pr-review-fleet-version-bump-caller", 2],
  ]) {
    const { component, source, body, manifest } = await syncedWorkflowCaller(componentName);
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.equal(
      managedTargets.length,
      expectedCount,
      `expected ${componentName} to manage ${expectedCount} targets, got ${JSON.stringify(managedTargets)}`,
    );
    for (const target of managedTargets) {
      assert.ok(!isPublicTarget(target), `${source} is managed for ${target}, which is public`);
      const root = await consumerCarrying({
        body,
        visibility: "private",
        selfHostedCi: true,
        filename: "on-pull-request-review.yml",
      });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} is managed for ${target} (private, enrolled) but does not audit clean with zero exceptions`,
      );
    }
    const publicRoot = await consumerCarrying({
      body,
      visibility: "public",
      selfHostedCi: false,
      filename: "on-pull-request-review.yml",
    });
    const rules = new Set(
      (
        await auditRepository({
          root: publicRoot,
          githubRepository: "melodic-software/claude-code-plugins",
        })
      ).map(({ rule }) => rule),
    );
    assert.ok(rules.has("public-self-hosted-routing"), `${source} must be private-only`);
  }
});

test("the opt-in work-implement caller audits clean on public targets, matches standards' local copy, and is rejected on private repos", async () => {
  const { component, source, body, manifest } = await syncedWorkflowCaller("work-implement-caller");
  const managedTargets = Object.entries(manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(component))
    .map(([target]) => target);
  const referencedTargets = Object.entries(manifest.targets)
    .filter(
      ([, definition]) =>
        (definition.managed ?? []).includes(component) ||
        (definition["locally-owned"] ?? []).includes(component),
    )
    .map(([target]) => target);
  assert.ok(referencedTargets.length > 0, `expected at least one target to reference ${component}`);
  for (const target of managedTargets) {
    assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
    const publicRoot = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root: publicRoot, githubRepository: target }),
      [],
      `${source} does not audit clean on public ${target}`,
    );
  }
  const standardsLocal = await readFile(
    new URL("../../.github/workflows/on-work-implement.yml", import.meta.url),
    "utf8",
  );
  assert.equal(
    standardsLocal,
    body,
    "standards/.github/workflows/on-work-implement.yml must match components/work-implement/on-work-implement.yml",
  );
  for (const target of ["melodic-software/standards", "melodic-software/ci-runner"]) {
    assert.ok(isPublicTarget(target));
    const publicRoot = await consumerCarrying({ body, visibility: "public", selfHostedCi: false });
    assert.deepEqual(
      await auditRepository({ root: publicRoot, githubRepository: target }),
      [],
      `${source} is expected to audit clean when opted into public ${target}`,
    );
  }
  const privateHostedRoot = await consumerCarrying({
    body,
    visibility: "private",
    selfHostedCi: true,
  });
  const privateFindings = await auditRepository({
    root: privateHostedRoot,
    githubRepository: "melodic-software/medley",
  });
  assert.ok(
    privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
    `${source} must fail closed with hosted-exception-required on private repos under $0 billing policy`,
  );
});

test("the hosted, canary, and fleet pr-unblock callers audit clean on enrolled targets and reject wrong visibility", async () => {
  for (const [componentName, expectedCount] of [
    ["pr-unblock-caller", 5],
    ["pr-unblock-canary-caller", 1],
  ]) {
    const { component, source, body, manifest } = await syncedWorkflowCaller(componentName);
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.equal(managedTargets.length, expectedCount, componentName);
    for (const target of managedTargets) {
      assert.ok(isPublicTarget(target), `${source} is managed for ${target}, which is private`);
      const publicRoot = await consumerCarrying({
        body,
        visibility: "public",
        selfHostedCi: false,
        filename: "on-pull-request-unblock.yml",
      });
      assert.deepEqual(
        await auditRepository({ root: publicRoot, githubRepository: target }),
        [],
        `${source} is managed for ${target} (public) but does not audit clean there`,
      );
    }
    const privateHostedRoot = await consumerCarrying({
      body,
      visibility: "private",
      selfHostedCi: true,
      filename: "on-pull-request-unblock.yml",
    });
    const privateFindings = await auditRepository({
      root: privateHostedRoot,
      githubRepository: "melodic-software/medley",
    });
    assert.ok(
      privateFindings.some(({ rule }) => rule === "hosted-exception-required"),
      `${source} must fail closed with hosted-exception-required on private repos under $0 billing policy`,
    );
  }
  const canary = await syncedWorkflowCaller("pr-unblock-canary-caller");
  const standardsLocal = await readFile(
    new URL("../../.github/workflows/on-pull-request-unblock.yml", import.meta.url),
    "utf8",
  );
  assert.equal(
    standardsLocal,
    canary.body,
    "standards/.github/workflows/on-pull-request-unblock.yml must match components/pr-unblock/on-pull-request-unblock-canary.yml",
  );
  const standardsRoot = await consumerCarrying({
    body: standardsLocal,
    visibility: "public",
    selfHostedCi: false,
    filename: "on-pull-request-unblock.yml",
  });
  assert.deepEqual(
    await auditRepository({ root: standardsRoot, githubRepository: "melodic-software/standards" }),
    [],
    "standards/.github/workflows/on-pull-request-unblock.yml must audit clean on melodic-software/standards",
  );

  const fleet = await syncedWorkflowCaller("pr-unblock-fleet-caller");
  const fleetTargets = Object.entries(fleet.manifest.targets)
    .filter(([, definition]) => (definition.managed ?? []).includes(fleet.component))
    .map(([target]) => target);
  assert.deepEqual(fleetTargets, ["melodic-software/medley"]);
  for (const target of fleetTargets) {
    assert.ok(!isPublicTarget(target), `${fleet.source} is managed for ${target}, which is public`);
    const root = await consumerCarrying({
      body: fleet.body,
      visibility: "private",
      selfHostedCi: true,
      filename: "on-pull-request-unblock.yml",
    });
    assert.deepEqual(
      await auditRepository({ root, githubRepository: target }),
      [],
      `${fleet.source} is managed for ${target} (private, enrolled) but does not audit clean with zero exceptions`,
    );
  }
  const publicRoot = await consumerCarrying({
    body: fleet.body,
    visibility: "public",
    selfHostedCi: false,
    filename: "on-pull-request-unblock.yml",
  });
  const rules = new Set(
    (
      await auditRepository({
        root: publicRoot,
        githubRepository: "melodic-software/claude-code-plugins",
      })
    ).map(({ rule }) => rule),
  );
  assert.ok(rules.has("public-self-hosted-routing"), `${fleet.source} must be private-only`);
});

test("telemetry-schedule, red-main-recovery, and silent-revert-canary callers audit clean across all enrolled public, canary, and private targets", async () => {
  for (const [componentName, filename, visibility, expectedCount] of [
    ["telemetry-schedule-caller", "on-telemetry-schedule.yml", "public", 5],
    ["telemetry-schedule-canary-caller", "on-telemetry-schedule.yml", "public", 2],
    ["telemetry-schedule-fleet-caller", "on-telemetry-schedule.yml", "private", 7],
    ["red-main-recovery-caller", "on-red-main-recovery.yml", "public", 5],
    ["red-main-recovery-canary-caller", "on-red-main-recovery.yml", "public", 2],
    ["red-main-recovery-fleet-caller", "on-red-main-recovery.yml", "private", 7],
    ["silent-revert-canary-caller", "post-merge-detect-silent-revert.yml", "public", 5],
    ["silent-revert-canary-main-caller", "post-merge-detect-silent-revert.yml", "public", 1],
    ["silent-revert-canary-fleet-caller", "post-merge-detect-silent-revert.yml", "private", 7],
  ]) {
    const { component, source, body, manifest } = await syncedWorkflowCaller(componentName);
    const managedTargets = Object.entries(manifest.targets)
      .filter(([, definition]) => (definition.managed ?? []).includes(component))
      .map(([target]) => target);
    assert.equal(managedTargets.length, expectedCount, componentName);
    assert.ok(!managedTargets.includes("melodic-software/control-hub"), componentName);
    assert.ok(!managedTargets.includes("melodic-software/knowledge-corpus"), componentName);
    for (const target of managedTargets) {
      assert.equal(
        isPublicTarget(target),
        visibility === "public",
        `${source} target ${target} visibility mismatch`,
      );
      const root = await consumerCarrying({
        body,
        visibility,
        selfHostedCi: visibility === "private",
        filename,
      });
      assert.deepEqual(
        await auditRepository({ root, githubRepository: target }),
        [],
        `${source} must audit clean on ${target} (${visibility})`,
      );
    }
    const oppositeVisibility = visibility === "public" ? "private" : "public";
    const oppositeRoot = await consumerCarrying({
      body,
      visibility: oppositeVisibility,
      selfHostedCi: oppositeVisibility === "private",
      filename,
    });
    const findings = await auditRepository({
      root: oppositeRoot,
      githubRepository:
        oppositeVisibility === "private"
          ? "melodic-software/medley"
          : "melodic-software/claude-code-plugins",
    });
    const expectedRule =
      oppositeVisibility === "private" ? "hosted-exception-required" : "public-self-hosted-routing";
    assert.ok(
      findings.some(({ rule }) => rule === expectedRule),
      `${source} must fail closed with ${expectedRule} on ${oppositeVisibility} repos`,
    );
  }
});
