import assert from "node:assert/strict";
import test from "node:test";

import { ConfigurationError } from "./runner-policy.mjs";
import { createTestHarness, FLEET_LABEL, HOSTED_WORKFLOW } from "./test-helpers.mjs";

const { audit, repository } = createTestHarness(test);

const macosJob = (label) => ({
  "ci.yml": `jobs:\n  macos:\n    runs-on: ${label}\n    steps: []\n`,
});

test("public jobs may pin the approved macOS image but not a billed larger macOS runner", async () => {
  const repo = (label) =>
    repository({ visibility: "public", selfHostedCi: false, workflows: macosJob(label) });
  assert.deepEqual(await audit(await repo("macos-26")), []);
  assert.deepEqual(
    (await audit(await repo("macos-26-xlarge"))).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("a private hosted-only repository cannot run a macOS job", async () => {
  const root = await repository({ selfHostedCi: false, workflows: macosJob("macos-26") });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["private-macos-runner"],
  );
});

test("an internal repository cannot run a macOS job whether hosted-only or enrolled", async () => {
  const hostedOnly = await repository({
    visibility: "internal",
    selfHostedCi: false,
    workflows: macosJob("macos-26"),
  });
  const hostedFindings = await audit(hostedOnly, { repositoryVisibility: "internal" });
  assert.deepEqual(
    hostedFindings.map(({ rule }) => rule),
    ["private-macos-runner"],
  );
  assert.match(hostedFindings[0].message, /bills on an internal repository/u);

  const enrolled = await repository({
    visibility: "internal",
    selfHostedCi: true,
    exceptions: {
      ".github/workflows/ci.yml#macos": {
        reason: "windows",
        justification: "Misdeclared to reach a billed macOS runner on an internal repo.",
      },
    },
    workflows: macosJob("macos-26"),
  });
  assert.deepEqual(
    (await audit(enrolled, { repositoryVisibility: "internal" })).map(({ rule }) => rule),
    ["private-macos-runner"],
  );

  const matrix = await repository({
    visibility: "internal",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, macos-26]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.ok(
    (await audit(matrix, { repositoryVisibility: "internal" })).some(
      ({ rule }) => rule === "private-macos-runner",
    ),
  );
});

test("no exception reason admits a macOS job on an enrolled private repository", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#macos": {
        reason: "windows",
        justification: "Misdeclared to reach a billed macOS runner.",
      },
    },
    workflows: macosJob("macos-26"),
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["private-macos-runner"],
  );
});

test("a private macOS matrix entry is refused too", async () => {
  const root = await repository({
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, macos-26]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.ok((await audit(root)).some(({ rule }) => rule === "private-macos-runner"));
});

test("a macOS label inside a JSON array, a list or quotes is refused on a private repository", async () => {
  for (const value of [`'["macos-26"]'`, `"macos-26, ubuntu-24.04"`, `"'macos-latest'"`]) {
    const root = await repository({
      selfHostedCi: false,
      workflows: {
        "ci.yml": `permissions:
  contents: read
jobs:
  build:
    uses: ./.github/workflows/build.yml
    with:
      runs-on: ${value}
`,
        "build.yml": `on:
  workflow_call:
    inputs:
      runs-on:
        type: string
permissions:
  contents: read
jobs:
  build:
    runs-on: \${{ fromJSON(inputs.runs-on) }}
    steps: []
`,
      },
    });
    assert.ok(
      (await audit(root)).some(({ rule }) => rule === "private-macos-runner"),
      `${value} is not refused`,
    );
  }
});

test("a private job whose matrix or with: value only mentions macos is not a macOS runner", async () => {
  const root = await repository({
    selfHostedCi: false,
    workflows: {
      "ci.yml": `permissions:
  contents: read
jobs:
  test:
    strategy:
      matrix:
        name: [skip-macos-legs]
    runs-on: ubuntu-24.04
    steps: []
  build:
    uses: ./.github/workflows/build.yml
    with:
      path: tools/macos/setup.sh
`,
      "build.yml": `on:
  workflow_call:
    inputs:
      path:
        type: string
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "private-macos-runner"),
    [],
  );
});

test("eligible private hosted job requires a machine-readable exception", async () => {
  const root = await repository({
    workflows: { "ci.yml": "jobs:\n  windows:\n    runs-on: windows-2025\n    steps: []\n" },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required"],
  );
});

test("allowlisted hosted exception is consumed", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#windows": {
        reason: "windows",
        justification: "The local fleet has no Windows worker backend.",
      },
    },
    workflows: { "ci.yml": "jobs:\n  windows:\n    runs-on: windows-2025\n    steps: []\n" },
  });
  assert.deepEqual(await audit(root), []);
});

test("public jobs reject dynamic runner indirection", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: \${{ vars.ARBITRARY_RUNNER }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted exception cannot authorize runner indirection", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "This job intentionally remains on a GitHub-hosted runner.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: \${{ vars.ARBITRARY_RUNNER }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("static allowlisted hosted matrix is supported", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("empty hosted matrix expression policy permits approved literals", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: { hostedMatrixExpressions: [] },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("empty hosted matrix expression policy disables matrix routing fail closed", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    policyOverrides: { hostedMatrixExpressions: [] },
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04]
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted matrix include cannot override the proven runner axis", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04]
        include:
          - os: ubuntu-24.04
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("hosted matrix exclude cannot alter the proven runner axis", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-24.04, windows-2025]
        exclude:
          - os: windows-2025
    runs-on: \${{ matrix.os }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("governed reusable workflow runner input is supported", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "reusable.yml": `on:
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

test("governed reusable runner input rejects workflow_dispatch co-trigger", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "reusable.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
  workflow_dispatch:
    inputs:
      runner:
        type: choice
        default: ${FLEET_LABEL}
        options: [${FLEET_LABEL}]
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );
});

test("a fleet-routed job container is rejected and requires matching hosted exception", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-required", "structural-hosted-only"],
  );
});

test("fleet-routed services are rejected even with matching hosted exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "Service containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  test:
    runs-on: ${FLEET_LABEL}
    services:
      postgres:
        image: postgres:18
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["structural-hosted-only"],
  );
});

test("reusable runner input cannot route a job container locally", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/reusable.yml#test": {
        reason: "job-container",
        justification: "Job containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "reusable.yml": `on:
  workflow_call:
    inputs:
      runner:
        type: string
        default: ubuntu-24.04
jobs:
  test:
    runs-on: \${{ inputs.runner }}
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["structural-hosted-only"],
  );
});

test("hosted job container passes with matching machine-readable exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "job-container",
        justification: "Job containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("hosted services pass with matching machine-readable exception", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "Service containers require the GitHub-hosted backend.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    services:
      postgres:
        image: postgres:18
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(root), []);
});

test("structural hosted exception reason must match the job shape", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "service-container",
        justification: "This intentionally exercises category validation.",
      },
    },
    workflows: {
      "ci.yml": `jobs:
  test:
    runs-on: ubuntu-24.04
    container: node:24
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["hosted-exception-category"],
  );
});

test("exception inventory drift fails", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#renamed": {
        reason: "service-container",
        justification: "The local fleet excludes service-container workloads.",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["exception-inventory-drift", "hosted-exception-required"],
  );
});

test("hosted-only repository rejects exception inventory", async () => {
  const root = await repository({
    visibility: "private",
    selfHostedCi: false,
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "This fixed hosted job does not route to the local fleet.",
      },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["exception-inventory-drift"],
  );
});

test("managed label is forbidden even when listed in a matrix", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `jobs:\n  test:\n    strategy:\n      matrix:\n        runner: [ubuntu-24.04, ${FLEET_LABEL}]\n    runs-on: \${{ matrix.runner }}\n    steps: []\n`,
    },
  });
  const rules = (await audit(root)).map(({ rule }) => rule);
  assert.deepEqual(rules, ["hosted-exception-required", "raw-self-hosted-label"]);
});

test("unrecognized hosted reason is a configuration error", async () => {
  const root = await repository({
    exceptions: {
      ".github/workflows/ci.yml#test": { reason: "because", justification: "No." },
    },
    workflows: { "ci.yml": HOSTED_WORKFLOW },
  });
  await assert.rejects(() => audit(root), ConfigurationError);
});

test("duplicate YAML keys fail closed", async () => {
  const root = await repository({
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    runs-on: windows-2025\n    steps: []\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["workflow-parse"],
  );
});

const pinnedStepWorkflow = (comment) =>
  "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
  "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
  ` # ${comment}\n`;

test("a pin comment claiming a different commit fails as provenance drift", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": pinnedStepWorkflow("99ac2f8 2026-07-11") },
  });
  const findings = (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift");
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /claims commit 99ac2f8/u);
});

test("a pin comment matching the pinned commit prefix passes", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": pinnedStepWorkflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("version, prose, hex-word, and date comments are not SHA claims", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "a.yml": pinnedStepWorkflow("v7.0.0"),
      "b.yml": pinnedStepWorkflow("reviewed canary contract"),
      "c.yml": pinnedStepWorkflow("acceded to on 2026-07-11"),
      "d.yml": pinnedStepWorkflow("20260711"),
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a full-length mismatched SHA in the comment fails as provenance drift", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("a drifted quoted pin is still audited", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: 'actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0'" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.equal((await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift").length, 1);
});

test("pin provenance drift reports the line of the uses entry for LF and CRLF files", async () => {
  const source =
    "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
    '      - run: |\n          echo one\n\n          echo two\n      - name: "folded\n          name"\n' +
    "        uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # 99ac2f8 2026-07-11\n";
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "crlf.yml": source.replaceAll("\n", "\r\n"), "lf.yml": source },
  });
  assert.deepEqual(
    (await audit(root))
      .filter(({ rule }) => rule === "pin-provenance-drift")
      .map(({ file, message }) => [file, message.split(":", 1)[0]]),
    [
      [".github/workflows/crlf.yml", "line 11"],
      [".github/workflows/lf.yml", "line 11"],
    ],
  );
});

test("an example uses line inside a run block scalar is not audited", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - run: |\n" +
        "          cat <<'DOC'\n" +
        "          uses: actions/checkout@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # 99ac2f8 2026-07-11\n" +
        "          DOC\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("a block-scalar example cannot borrow the SHA of a real parsed pin", async () => {
  const root = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml":
        "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
        "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 9c091bb 2026-07-11\n" +
        "      - run: |\n" +
        "          uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
        " # 99ac2f8 2026-07-11\n",
    },
  });
  assert.deepEqual(
    (await audit(root)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );
});

test("uppercase pins and provenance claims are audited case-insensitively", async () => {
  const matching = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("9C091BB 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": pinnedStepWorkflow("99AC2F8 2026-07-11").replace(
        "9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
        "9C091BB21B7C1C1D1991BB908D89E4E9DDDFE3E0",
      ),
    },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});

test("anchored uses scalars retain provenance enforcement", async () => {
  const workflow = (comment) =>
    "jobs:\n  test:\n    runs-on: ubuntu-24.04\n    steps:\n" +
    "      - uses: &checkout actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0" +
    ` # ${comment}\n`;

  const matching = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": workflow("9c091bb 2026-07-11") },
  });
  assert.deepEqual(
    (await audit(matching)).filter(({ rule }) => rule === "pin-provenance-drift"),
    [],
  );

  const mismatched = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: { "ci.yml": workflow("99ac2f8 2026-07-11") },
  });
  assert.equal(
    (await audit(mismatched)).filter(({ rule }) => rule === "pin-provenance-drift").length,
    1,
  );
});

test("public jobs may pin ubuntu-24.04-arm while enrolled private and internal repos still require a hosted exception", async () => {
  const armWorkflow = {
    "ci.yml": "jobs:\n  test:\n    runs-on: ubuntu-24.04-arm\n    steps: []\n",
  };
  const publicRepo = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: armWorkflow,
  });
  assert.deepEqual(await audit(publicRepo), []);

  const privateNoException = await repository({
    visibility: "private",
    selfHostedCi: true,
    workflows: armWorkflow,
  });
  assert.deepEqual(
    (await audit(privateNoException)).map(({ rule }) => rule),
    ["hosted-exception-required"],
  );

  const privateWithException = await repository({
    visibility: "private",
    selfHostedCi: true,
    exceptions: {
      ".github/workflows/ci.yml#test": {
        reason: "docker-socket",
        justification: "ARM64 container workflow remains on GitHub-hosted ARM runner.",
      },
    },
    workflows: armWorkflow,
  });
  assert.deepEqual(await audit(privateWithException), []);

  const internalNoException = await repository({
    visibility: "internal",
    selfHostedCi: true,
    workflows: armWorkflow,
  });
  assert.deepEqual(
    (await audit(internalNoException, { repositoryVisibility: "internal" })).map(
      ({ rule }) => rule,
    ),
    ["hosted-exception-required"],
  );
});

test("hostedMatrixExpressions supports dotted matrix.partition.runner over static hosted partition objects", async () => {
  const valid = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test-bash:
    runs-on: \${{ matrix.partition.runner }}
    strategy:
      matrix:
        partition:
          - { id: guardrails, runner: ubuntu-24.04 }
          - { id: source-control, runner: ubuntu-24.04-arm }
    steps: []
`,
    },
  });
  assert.deepEqual(await audit(valid), []);

  const invalidLabel = await repository({
    visibility: "public",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test-bash:
    runs-on: \${{ matrix.partition.runner }}
    strategy:
      matrix:
        partition:
          - { id: guardrails, runner: ubuntu-24.04 }
          - { id: custom, runner: ubuntu-24.04-16core }
    steps: []
`,
    },
  });
  assert.deepEqual(
    (await audit(invalidLabel)).map(({ rule }) => rule),
    ["runner-target-contract"],
  );

  const privateMacos = await repository({
    visibility: "private",
    selfHostedCi: false,
    workflows: {
      "ci.yml": `jobs:
  test-bash:
    runs-on: \${{ matrix.partition.runner }}
    strategy:
      matrix:
        partition:
          - { id: guardrails, runner: macos-26 }
    steps: []
`,
    },
  });
  assert.ok((await audit(privateMacos)).some(({ rule }) => rule === "private-macos-runner"));
});
