import assert from "node:assert/strict";
import test from "node:test";

import {
  CANONICAL_OBSERVER_SECRET_EXPRESSION,
  createTestHarness,
  FLEET_LABEL,
} from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

test("omitted permissions keep a full-SHA untrusted action off the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - uses: attacker/untrusted-action@0123456789abcdef0123456789abcdef01234567
`,
    },
  });
  const findings = await audit(root);
  assert.deepEqual(
    findings.map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
  assert.match(findings[0].message, /omitted GITHUB_TOKEN permissions/);
});

test("empty and read-or-none permission mappings are explicit local-safe boundaries", async () => {
  for (const declaration of [
    "permissions: {}",
    "permissions:\n  contents: read\n  packages: none",
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `${declaration}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(await audit(root), [], declaration);
  }
});

test("omitted local permissions require the precise privileged hosted exception", async () => {
  for (const [reason, expectedRules] of [
    ["docker-socket", ["hosted-exception-category", "privileged-hosted-only"]],
    ["privileged-control-plane", ["privileged-hosted-only"]],
  ]) {
    const root = await repository({
      exceptions: {
        ".github/workflows/ci.yml#test": {
          reason,
          justification: "Unknown repository token defaults must remain on the hosted backend.",
        },
      },
      workflows: {
        "ci.yml": `jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expectedRules,
      reason,
    );
  }
});

test("read-only job permissions keep a fleet-literal workload locally routable", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("job permissions replace inherited workflow permissions", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: write-all
jobs:
  test:
    permissions:
      contents: read
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("workflow permissions are inherited when a workload has no job override", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions:
  contents: write
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("write-all and every write-capable GITHUB_TOKEN scope require privileged hosted execution", async () => {
  const writableScopes = [
    "actions",
    "artifact-metadata",
    "attestations",
    "checks",
    "code-quality",
    "contents",
    "deployments",
    "discussions",
    "id-token",
    "issues",
    "packages",
    "pages",
    "pull-requests",
    "security-events",
    "statuses",
  ];
  for (const permissions of ["write-all", ...writableScopes.map((scope) => `${scope}: write`)]) {
    const declaration =
      permissions === "write-all"
        ? "    permissions: write-all"
        : `    permissions:\n      ${permissions}`;
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
${declaration}
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `permissions declaration must remain hosted: ${permissions}`,
    );
  }
});

test("deployment environments cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  deploy:
    runs-on: ${FLEET_LABEL}
    environment: production
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("explicit secret credentials cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: ./test.sh
        env:
          TOKEN: \${{ secrets.CROSS_REPOSITORY_TOKEN }}
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("workflow-level secret environment values are inherited by local workloads", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
env:
  TOKEN: \${{ secrets['CROSS_REPOSITORY_TOKEN'] }}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("credential-minting actions cannot run on the local fleet", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  mint:
    runs-on: ${FLEET_LABEL}
    steps:
      - uses: actions/create-github-app-token@v2
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "privileged-hosted-only"],
  );
});

test("exact GitHub-provided token expressions are allowed only in read-only step env/with", async () => {
  for (const expression of [
    CANONICAL_OBSERVER_SECRET_EXPRESSION.replace("CI_RUNNER_OBSERVER_PRIVATE_KEY", "GITHUB_TOKEN"),
    `\${{ github.token }}`,
  ]) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions:
  contents: read
  packages: read
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: ${expression}
      - uses: actions/setup-node@0123456789abcdef0123456789abcdef01234567
        with:
          token: ${expression}
`,
      },
    });
    assert.deepEqual(await audit(root), [], `canonical token expression must pass: ${expression}`);
  }
});

test("GitHub token expressions require statically read-only effective permissions", async () => {
  for (const permissions of ["", "    permissions:\n      packages: write\n"]) {
    const root = await repository({
      workflows: {
        "ci.yml": `jobs:
  test:
${permissions}    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
    );
  }
});

test("GitHub token aliases, case variants, and transformed expressions fail closed", async () => {
  const variants = [
    `\${{ secrets.github_token }}`,
    `\${{ secrets['GITHUB_TOKEN'] }}`,
    `\${{ secrets [ 'PACKAGES_TOKEN' ] }}`,
    `\${{ format('{0}', secrets.GITHUB_TOKEN) }}`,
    `\${{ format('}}', secrets.PACKAGES_TOKEN) }}`,
    `\${{ github['token'] }}`,
    `\${{ github [ "token" ] }}`,
    `\${{ github.Token }}`,
    `\${{ secrets.GITHUB_TOKEN || 'fallback' }}`,
    `\${{ secrets.PACKAGES_TOKEN }}`,
    `prefix \${{ vars.FLAG }} suffix \${{ secrets.PACKAGES_TOKEN }}`,
    `\${{ secrets.PACKAGES_TOKEN`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: ${expression}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `credential variant must remain hosted: ${expression}`,
    );
  }
});

test("whole credential contexts and direct credential properties remain hosted", async () => {
  const variants = [
    `\${{ toJSON(secrets) }}`,
    `\${{ toJSON( secrets ) }}`,
    `\${{ format('{0}', toJSON(secrets)) }}`,
    `\${{ toJSON(github) }}`,
    `\${{ secrets }}`,
    `\${{ format('{0}', github) }}`,
    `\${{ secrets.PACKAGES_TOKEN }}`,
    `\${{ format('{0}', github.token) }}`,
    `\${{ github[format('{0}{1}', 'to', 'ken')] }}`,
    `\${{ github[fromJSON('"token"')] }}`,
    `\${{ github['to' + 'ken'] }}`,
    `\${{ github[*] }}`,
    `\${{ toJSON(github.*) }}`,
    `\${{ github['repository' }}`,
    `\${{ github["repository"] }}`,
    `prefix \${{ vars.FLAG }} suffix \${{ toJSON(secrets) }}`,
    `\${{ toJSON(secrets)`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          CREDENTIAL_CONTEXT: ${expression}
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `credential context must remain hosted: ${expression}`,
    );
  }
});

test("non-credential expression lookalikes remain eligible for the local fleet", async () => {
  const variants = [
    "secrets.PACKAGES_TOKEN",
    `\${{ mysecrets.PACKAGES_TOKEN }}`,
    `\${{ secretsValue }}`,
    `\${{ githubish }}`,
    `\${{ github.tokens }}`,
    `\${{ github['tokens'] }}`,
    `\${{ github.repository }}`,
    `\${{ github['repository'] }}`,
    `\${{ github['repository-owner'] }}`,
    `\${{ github.secrets }}`,
    `\${{ github.token_type }}`,
    `\${{ github['token_type'] }}`,
    `\${{ vars.CREDENTIAL }}`,
    `\${{ vars.secrets }}`,
    `\${{ vars.github }}`,
    `\${{ toJSON('secrets') }}`,
    `\${{ toJSON('github') }}`,
    `\${{ format('secrets github.token', vars.VALUE) }}`,
    `\${{ format('It''s github.token and secrets', vars.VALUE) }}`,
    `prefix \${{ vars.secrets }} suffix \${{ github.repository }}`,
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          BENIGN: ${expression}
`,
      },
    });
    assert.deepEqual(await audit(root), [], `benign lookalike must pass: ${expression}`);
  }
});

test("long repeated expression prefixes without credentials remain eligible", async () => {
  const repeatedPrefix = "${{".repeat(20_000);
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: npm test
        env:
          BENIGN: "${repeatedPrefix} github.tokens }}"
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("implicit job conditions keep credential contexts off the local fleet", async () => {
  const variants = [
    "github.token",
    "github['token']",
    "github[format('{0}{1}', 'to', 'ken')]",
    `github[fromJSON('"token"')]`,
    "github[*]",
    "toJSON(github.*)",
    "github",
    "secrets",
    "format('{0}', toJSON(secrets))",
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    if: ${expression}
    runs-on: ${FLEET_LABEL}
    steps: []
`,
      },
    });
    const workloadFindings = (await audit(root)).filter(({ job }) => job === "test");
    assert.ok(
      workloadFindings.some(({ rule }) => rule === "privileged-hosted-only"),
      `implicit job credential must remain hosted: ${expression}`,
    );
  }
});

test("implicit step conditions keep credential contexts off the local fleet", async () => {
  const variants = [
    "github.token",
    "github['token']",
    "github[format('{0}{1}', 'to', 'ken')]",
    `github[fromJSON('"token"')]`,
    "github[*]",
    "toJSON(github.*)",
    "github",
    "secrets",
    "format('{0}', toJSON(secrets))",
  ];
  for (const expression of variants) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - if: ${expression}
        run: npm test
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
      `implicit step credential must remain hosted: ${expression}`,
    );
  }
});

test("implicit conditions allow static noncredential GitHub fields and quoted text", async () => {
  const conditions = [
    "github.repository == 'owner/repo'",
    "github['repository'] == 'owner/repo'",
    "contains('github.token secrets', github.repository)",
  ];
  for (const condition of conditions) {
    const root = await repository({
      workflows: {
        "ci.yml": `permissions: read-all
jobs:
  test:
    if: ${condition}
    runs-on: ${FLEET_LABEL}
    steps:
      - if: ${condition}
        run: npm test
`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      [],
      `benign implicit condition must add no credential finding: ${condition}`,
    );
  }
});

test("GitHub-provided tokens are rejected outside narrow step env/with values", async () => {
  const workflows = [
    `permissions: read-all
env:
  NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps: []
`,
    `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    env:
      NODE_AUTH_TOKEN: \${{ github.token }}
    steps: []
`,
    `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    steps:
      - run: echo \${{ secrets.GITHUB_TOKEN }}
`,
  ];
  for (const workflow of workflows) {
    const root = await repository({ workflows: { "ci.yml": workflow } });
    const workloadFindings = (await audit(root)).filter(({ job }) => job === "test");
    assert.deepEqual(
      workloadFindings.map(({ rule }) => rule),
      ["hosted-exception-required", "privileged-hosted-only"],
    );
  }
});
