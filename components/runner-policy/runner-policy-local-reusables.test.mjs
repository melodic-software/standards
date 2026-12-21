import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import {
  BASE_POLICY,
  createTestHarness,
  FLEET_LABEL,
  FLEET_WORKFLOW,
  HOSTED_ONLY_POLICY,
  HOSTED_WORKFLOW,
  SECRET_REUSABLE_REFERENCE,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

test("repository-local runner-input workflow accepts the governed fleet label", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("repository-local runner-input workflow admits policy-allowlisted hosted defaults and rejects unallowlisted or managed defaults", async () => {
  for (const defaultRunner of ["ubuntu-slim", "ubuntu-24.04-arm"]) {
    const publicRoot = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  check:
    uses: ./.github/workflows/check.yml
`,
        "check.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ${defaultRunner}
jobs:
  lint:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
      },
    });
    assert.deepEqual(await audit(publicRoot), [], `${defaultRunner} should pass on public repo`);
  }

  const privateArmOmitted = await repository({
    visibility: "private",
    selfHostedCi: true,
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  check:
    uses: ./.github/workflows/check.yml
`,
      "check.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04-arm
jobs:
  lint:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(privateArmOmitted)).map(({ rule }) => rule),
    ["hosted-exception-required"],
  );

  const privateArmOverriddenToFleet = await repository({
    visibility: "private",
    selfHostedCi: true,
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  check:
    uses: ./.github/workflows/check.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "check.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04-arm
jobs:
  lint:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(privateArmOverriddenToFleet), []);

  for (const disallowedDefault of ["windows-2025", "macos-26", FLEET_LABEL]) {
    const disallowedRoot = await repository({
      visibility: "public",
      selfHostedCi: false,
      workflows: {
        "check.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ${disallowedDefault}
jobs:
  lint:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
      },
    });
    assert.ok(
      (await audit(disallowedRoot)).some(({ rule }) => rule === "runner-target-contract"),
      `${disallowedDefault} must not be allowed as a reusable workflow default`,
    );
  }

  const policyDrivenDefault = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: {
      approvedHostedRunnerLabels: [...BASE_POLICY.approvedHostedRunnerLabels, "ubuntu-24.04-next"],
      fallbackLabelAllowlist: [...BASE_POLICY.fallbackLabelAllowlist, "ubuntu-24.04-next"],
    },
    workflows: {
      "check.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04-next
jobs:
  lint:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(policyDrivenDefault), []);
});

test("required repository-local runner input must be supplied by every caller", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  build:
    uses: ./.github/workflows/build.yml
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    permissions: read-all
    steps: []
`,
    },
  });
  assert.ok(
    (await audit(root)).some(({ message }) => message.includes("omits required inputs: runner")),
  );
});

test("policy schema fixes the hosted sentinel label and declared marker", async () => {
  for (const policyOverrides of [
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinel: "windows-2025",
      },
    },
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinelMarker: "something-else",
      },
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(
      () => audit(root),
      /governedReusableRunnerInput\.(failureSentinel|failureSentinelMarker)/,
    );
  }
});

test("failureSentinel must be an approved hosted runner label", async () => {
  for (const policyOverrides of [
    {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        failureSentinel: "another-unmatched-label",
      },
    },
    {
      approvedHostedRunnerLabels: ["windows-2025"],
      fallbackLabelAllowlist: ["windows-2025", FLEET_LABEL],
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(
      () => audit(root),
      /failureSentinel must be an approved hosted runner label|governedReusableRunnerInput\.failureSentinel/,
    );
  }
});

test("failureSentinelMarker cannot enter any hosted or managed runner label set", async () => {
  for (const policyOverrides of [
    {
      approvedHostedRunnerLabels: [
        ...BASE_POLICY.approvedHostedRunnerLabels,
        BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker,
      ],
    },
    {
      forbiddenHostedRunnerLabels: [
        ...BASE_POLICY.forbiddenHostedRunnerLabels,
        BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker,
      ],
    },
    {
      managedLabelPatterns: [...BASE_POLICY.managedLabelPatterns, "^ci-runner-selection-failed$"],
    },
  ]) {
    const root = await repository({
      policyOverrides,
      workflows: { "ci.yml": HOSTED_WORKFLOW },
    });
    await assert.rejects(() => audit(root), /failureSentinelMarker must remain outside/);
  }
});

test("fallback label allowlist policy remains required", async () => {
  const root = await repository({
    policyOverrides: { fallbackLabelAllowlist: undefined },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message === "policy must have required property 'fallbackLabelAllowlist'",
  );
});

test("governed fallback default must be listed in the fallback label allowlist", async () => {
  const root = await repository({
    policyOverrides: {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        "policy.governedReusableRunnerInput.default must be in policy.fallbackLabelAllowlist",
  );
});

test("a hosted label removed from the approved set can no longer be the fallback default", async () => {
  const root = await repository({
    policyOverrides: {
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "ubuntu-22.04",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        "policy.governedReusableRunnerInput.default must be an approved hosted runner label",
  );
});

test("an allowlist entry that is neither hosted-approved nor managed fails configuration", async () => {
  const root = await repository({
    policyOverrides: {
      fallbackLabelAllowlist: [...BASE_POLICY.fallbackLabelAllowlist, "self-hosted"],
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(
    () => audit(root),
    (error) =>
      error instanceof ConfigurationError &&
      error.message ===
        'policy.fallbackLabelAllowlist entry "self-hosted" must be an approved hosted runner label or match a managed label pattern',
  );
});

test("the shipped fallback default satisfies the fallback label allowlist", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("the fallback label allowlist can be extended to admit another approved default", async () => {
  const root = await repository({
    policyOverrides: {
      fallbackLabelAllowlist: [...BASE_POLICY.fallbackLabelAllowlist, "windows-2025"],
      governedReusableRunnerInput: {
        ...BASE_POLICY.governedReusableRunnerInput,
        default: "windows-2025",
      },
    },
    workflows: {
      "ci.yml": FLEET_WORKFLOW,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("sentinel marker is not a general local reusable runner value", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runner: ${BASE_POLICY.governedReusableRunnerInput.failureSentinelMarker}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        required: true
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.ok((await audit(root)).length > 0);
});

test("repository-local hosted structural and privileged jobs are inspected at their definitions", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/hosted.yml#service": {
        reason: "service-container",
        justification: "The service-container job remains on the hosted backend.",
      },
      ".github/workflows/hosted.yml#publish": {
        reason: "privileged-control-plane",
        justification: "The write-scoped control-plane job remains hosted.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  hosted:
    uses: ./.github/workflows/hosted.yml
`,
      "hosted.yml": `on:
  workflow_call:
jobs:
  service:
    runs-on: ubuntu-24.04
    services:
      postgres:
        image: postgres:18
    steps: []
  publish:
    permissions:
      contents: write
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable calls may pass write permission only when every local job narrows it", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/mixed.yml#windows": {
        reason: "privileged-control-plane",
        justification: "The fixed Windows job inherits the caller's write-capable token.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  shell:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/mixed.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "mixed.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  linux:
    permissions:
      contents: read
    runs-on: \${{ inputs.runner }}
    steps: []
  windows:
    runs-on: windows-2025
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable workflow permissions can explicitly narrow a caller write grant", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  build:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
permissions: read-all
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("local reusable dynamic jobs reject inherited write when they omit a read-only override", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  build:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/build.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.some(({ rule }) => rule === "local-reusable-permissions"));
  assert.ok(findings.some(({ file, job }) => file.endsWith("build.yml") && job === "test"));
});

test("local reusable fixed-hosted jobs inheriting write require the privileged category", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/mixed.yml#windows": {
        reason: "windows",
        justification: "This deliberately exercises inherited-permission category enforcement.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  call:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/mixed.yml
`,
      "mixed.yml": `on:
  workflow_call:
jobs:
  windows:
    runs-on: windows-2025
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
});

test("local reusable permission narrowing is preserved through nested calls", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  call:
    permissions:
      pull-requests: write
    uses: ./.github/workflows/middle.yml
    with:
      runner: ${FLEET_LABEL}
`,
      "middle.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  call:
    uses: ./.github/workflows/leaf.yml
    with:
      runner: \${{ inputs.runner }}
`,
      "leaf.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    permissions:
      contents: read
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("repository-local reusable path traversal and unknown files fail closed", async () => {
  for (const reference of [
    "./.github/workflows/../outside.yml",
    "./.github/workflows/missing.yml",
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ${reference}
`,
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /traversal|does not exist/.test(message)));
  }
});

test("repository-local reusable calls reject extra inputs and secrets", async () => {
  for (const extra of ["with:\n      unexpected: value", "secrets:\n      unexpected: value"]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/called.yml
    ${extra}
`,
        "called.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
      },
      exceptions: {
        ".github/workflows/called.yml#test": {
          reason: "docker-socket",
          justification: "The fixture's called workload remains hosted.",
        },
      },
    });
    const findings = await audit(root);
    assert.ok(findings.some(({ rule }) => rule === "runner-target-contract"));
    assert.ok(findings.some(({ message }) => /undeclared (?:inputs|secrets)/.test(message)));
  }
});

test("repository-local reusable recursion is rejected", async () => {
  const root = await repository({
    workflows: {
      "a.yml": `on:
  workflow_call:
jobs:
  call-b:
    uses: ./.github/workflows/b.yml
`,
      "b.yml": `on:
  workflow_call:
jobs:
  call-a:
    uses: ./.github/workflows/a.yml
`,
    },
  });
  const findings = await audit(root);
  assert.ok(findings.filter(({ message }) => /recursion cycle/.test(message)).length >= 2);
});

function supportsSymlinks() {
  const probe = mkdtempSync(path.join(tmpdir(), "symlink-probe-"));
  try {
    symlinkSync("target", path.join(probe, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

if (supportsSymlinks()) {
  test("repository-local reusable workflow symlinks are rejected", async () => {
    const root = await repository({
      exceptions: {
        ".github/workflows/real.yml#test": {
          reason: "docker-socket",
          justification: "The real fixture workflow remains hosted.",
        },
      },
      workflows: {
        "ci.yml": `jobs:
  call:
    uses: ./.github/workflows/link.yml
`,
        "real.yml": `on:
  workflow_call:
jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
      },
    });
    await symlink("real.yml", path.join(root, ".github", "workflows", "link.yml"), "file");
    const findings = await audit(root);
    assert.ok(findings.some(({ message }) => /symlink|regular workflow file/.test(message)));
  });
}

test("hosted-only reusable contract rejects an alternate secret expression", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  review:
    uses: ${SECRET_REUSABLE_REFERENCE}
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: \${{ secrets.UNRELATED }}
`,
    },
  });
  await writeFile(
    path.join(root, "runner-policy-policy.json"),
    `${JSON.stringify(HOSTED_ONLY_POLICY, null, 2)}\n`,
  );
  const findings = await audit(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "runner-target-contract");
  assert.match(findings[0].message, /must be exactly/);
});
