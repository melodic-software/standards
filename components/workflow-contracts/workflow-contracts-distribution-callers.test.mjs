import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { parse } from "yaml";

import {
  DELETE_EVIDENCE_START_MINUTES,
  deleteEvidenceSource,
  OWN_DELETE_EVIDENCE_START_MINUTE,
} from "../../distribution/render-workflow-callers.mjs";
import { REUSABLE_WORKFLOW_PREFIX } from "../github-actions-conventions/first-party-refs.mjs";
import { PLATFORM_LABELS } from "../runner-roles/check-runner-roles.mjs";
import {
  createTestHarness,
  HISTORICAL_CONTRACTS,
  pathOf,
  REPINE_LANE_SHA_V0_22_0,
  REPINE_LANE_SHA_V0_22_1,
  REPINE_LANE_SHA_V0_22_2,
} from "./test-helpers.mjs";
import { auditRepository } from "./workflow-contracts.mjs";

const { audit, consumer, repository } = createTestHarness(test);

const TARGET_VISIBILITY = new Map([
  ["melodic-software/.github", "public"],
  ["melodic-software/agent-prompts", "public"],
  ["melodic-software/automation-console", "public"],
  ["melodic-software/ci-workflows", "public"],
  ["melodic-software/claude-code-account-rotation", "public"],
  ["melodic-software/gh-preflight", "public"],
  ["melodic-software/pr-pipeline-sandbox", "public"],
  ["melodic-software/standards", "public"],
  ["melodic-software/tools", "public"],
  ["melodic-software/asset-library", "private"],
  ["melodic-software/azure-iac", "private"],
  ["melodic-software/game-studio", "private"],
  ["melodic-software/knowledge-corpus", "private"],
  ["melodic-software/songwriting", "private"],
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

async function auditHistorical(reference, workflow) {
  const root = await repository({
    contracts: { [pathOf(reference)]: HISTORICAL_CONTRACTS[reference] },
    workflows: { "ci.yml": workflow },
  });
  return audit(root);
}

test("a governed caller of issue-triage-label at the wave tag is admitted", async () => {
  const reference = `melodic-software/ci-workflows/.github/workflows/issue-triage-label.yml@${REPINE_LANE_SHA_V0_22_0}`;
  const findings = await auditHistorical(
    reference,
    `permissions: read-all
jobs:
  triage:
    permissions:
      issues: write
    uses: ${reference}
    with:
      label: needs-triage
`,
  );
  assert.deepEqual(findings, []);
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
  assert.deepEqual(await auditHistorical(reference, workflow("      contents: read")), []);
  const findings = await auditHistorical(reference, workflow("      pull-requests: read"));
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
  assert.deepEqual(
    await auditHistorical(
      reference,
      workflow("      contents: read\n      security-events: write"),
    ),
    [],
  );
  const findings = await auditHistorical(reference, workflow("      contents: read"));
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
  { reusable: "checks", job: "checks", permissions: ["contents: read", "pull-requests: read"] },
  { reusable: "issue-triage-label", job: "triage", permissions: ["issues: write"] },
  { reusable: "osv-scanner", job: "scan", permissions: ["contents: read"] },
  { reusable: "zizmor", job: "zizmor", permissions: ["contents: read", "security-events: write"] },
];

for (const [tag, sha] of [
  ["wave patch", REPINE_LANE_SHA_V0_22_1],
  ["convergence", REPINE_LANE_SHA_V0_22_2],
]) {
  test(`a governed caller of each reusable at the ${tag} tag is admitted`, async () => {
    let asserted = 0;
    for (const { reusable, job, permissions, secrets = [] } of WAVE_PATCH_TAG_CALLERS) {
      const reference = `melodic-software/ci-workflows/.github/workflows/${reusable}.yml@${sha}`;
      const block = (keys) => keys.map((key) => `      ${key}`).join("\n");
      const findings = await auditHistorical(
        reference,
        `permissions: read-all
jobs:
  ${job}:
    permissions:
${block(permissions)}
    uses: ${reference}
${secrets.length > 0 ? `    secrets:\n${block(secrets)}\n` : ""}`,
      );
      assert.deepEqual(findings, [], `a governed caller of ${reusable} was not admitted`);
      asserted += 1;
    }
    assert.equal(asserted, 6);
  });
}

const readStandards = (file) => readFile(new URL(`../../${file}`, import.meta.url), "utf8");
const manifest = parse(await readStandards("distribution/sync-manifest.yml"));
const runnerRoles = JSON.parse(await readStandards("components/runner-roles/runner-roles.json"));
const ROLE_FALLBACK_BY_VARIABLE = new Map(
  runnerRoles.roles.map(({ variable, defaultRunner }) => [variable, defaultRunner]),
);
const RUNNER_ROLE_EXPRESSION = /^\$\{\{ vars\.(RUNNER_ROLE_[A-Z_]+) \|\| '([^']+)' \}\}$/u;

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

const CALLED_WORKFLOW_AT_V1 =
  /(uses: melodic-software\/ci-workflows\/\.github\/workflows\/\S+)@v1$/gmu;

test("every synced workflow caller audits clean at @v1 and rejects @main", async () => {
  assert.ok(WORKFLOW_CALLERS.length > 0, "expected at least one synced workflow caller");
  for (const { source, destination } of WORKFLOW_CALLERS) {
    const fileName = destination.slice(destination.lastIndexOf("/") + 1);
    const text = await readStandards(source);
    assert.deepEqual(
      await auditRepository({ root: await consumer({ [fileName]: text }) }),
      [],
      source,
    );
    const atMain = text.replace(CALLED_WORKFLOW_AT_V1, "$1@main");
    if (atMain !== text) {
      const findings = await auditRepository({ root: await consumer({ [fileName]: atMain }) });
      assert.ok(
        findings.some((f) => f.rule === "runner-target-contract" && /@main/.test(f.message)),
        `${source}: expected @main rejection, got ${JSON.stringify(findings)}`,
      );
    }
  }
});

const PUBLIC_PLATFORM_WORKFLOW_JOBS = new Set([
  ".github/workflows/_pr-policy-checks.yml#check-policy-suites",
  ".github/workflows/_pr-policy-checks.yml#check-distribution-and-pr",
  ".github/workflows/_pr-policy-checks.yml#check-cloud-and-actions",
  ".github/workflows/_pr-policy-checks.yml#check-callers",
  ".github/workflows/_pr-policy-checks.yml#check-core-languages",
  ".github/workflows/_pr-policy-checks.yml#check-platforms",
]);
const MATRIX_RUNNER = /^\$\{\{ matrix\.os \}\}$/u;

function namesOnlyPlatforms(job) {
  const runner = job["runs-on"];
  const runners = MATRIX_RUNNER.test(runner) ? job.strategy.matrix.os : [runner];
  return runners.every((name) => PLATFORM_LABELS.has(name));
}

const workflowEntries = await readdir(new URL("../../.github/workflows/", import.meta.url));
const workflowFiles = [
  ...WORKFLOW_CALLERS.map(({ source }) => source),
  ...workflowEntries
    .filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => `.github/workflows/${name}`),
];

test("synced callers and repository workflows call ci-workflows reusable workflows at @v1", async () => {
  let checkedCalls = 0;
  for (const file of workflowFiles) {
    const workflow = parse(await readStandards(file));
    for (const [jobId, { uses }] of Object.entries(workflow.jobs ?? {})) {
      if (uses?.startsWith(REUSABLE_WORKFLOW_PREFIX)) {
        assert.ok(uses.endsWith("@v1"), `${file}#${jobId}: ${uses}`);
        checkedCalls += 1;
      }
    }
  }
  assert.ok(checkedCalls > 0, "expected at least one ci-workflows call");
});

test("every synced caller and repository workflow aligns its runner role fallback with runner-roles.json", async () => {
  let checkedJobs = 0;
  for (const file of workflowFiles) {
    const workflow = parse(await readStandards(file));
    for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
      if (typeof job["runs-on"] !== "string") {
        continue;
      }
      if (PUBLIC_PLATFORM_WORKFLOW_JOBS.has(`${file}#${jobId}`) && namesOnlyPlatforms(job)) {
        continue;
      }
      const match = RUNNER_ROLE_EXPRESSION.exec(job["runs-on"]);
      assert.ok(match, `${file}#${jobId}: unexpected runs-on ${JSON.stringify(job["runs-on"])}`);
      const [, variable, fallback] = match;
      assert.equal(
        fallback,
        ROLE_FALLBACK_BY_VARIABLE.get(variable),
        `${file}#${jobId}: ${variable} must fall back to ${ROLE_FALLBACK_BY_VARIABLE.get(variable)}`,
      );
      checkedJobs += 1;
    }
  }
  assert.ok(checkedJobs > 0, "expected at least one job with a runner-role expression");
});

const TRUST_ROOTS = [
  "melodic-software/azure-iac",
  "melodic-software/github-iac",
  "melodic-software/provisioning",
];

test("a trust root receives no job on a spillover runner", async () => {
  const spilloverVariables = new Set(
    runnerRoles.roles
      .filter(({ spilloverEligible }) => spilloverEligible)
      .map(({ variable }) => variable),
  );
  for (const target of TRUST_ROOTS) {
    const { managed } = manifest.targets[target];
    const sources = WORKFLOW_CALLERS.filter(({ component }) => managed.includes(component));
    assert.ok(sources.length > 0, target);
    for (const { source } of sources) {
      for (const [jobId, job] of Object.entries(parse(await readStandards(source)).jobs)) {
        const variable = RUNNER_ROLE_EXPRESSION.exec(job["runs-on"] ?? "")?.[1];
        assert.ok(!spilloverVariables.has(variable), `${target}: ${source}#${jobId}`);
      }
    }
  }
});

test("the hosted contract check goes to exactly the trust roots, at the shared path", () => {
  assert.deepEqual(targetsManaging("pr-check-contract-hosted-caller"), TRUST_ROOTS);
  for (const target of TRUST_ROOTS) {
    const { managed, "dest-overrides": overrides } = manifest.targets[target];
    assert.ok(!managed.includes("pr-check-contract-caller"), target);
    assert.deepEqual(
      overrides["pr-check-contract-hosted-caller"],
      {
        "components/pr-check-contract/pr-check-contract-hosted.yml":
          ".github/workflows/pr-check-contract.yml",
      },
      target,
    );
  }
});

test("the review caller for approving reviews goes only to the sandbox, at the shared path", () => {
  const component = "pr-approving-review-caller";
  const [target, ...others] = targetsManaging(component);
  assert.equal(target, "melodic-software/pr-pipeline-sandbox");
  assert.deepEqual(others, []);
  const { managed, "dest-overrides": overrides } = manifest.targets[target];
  assert.ok(!managed.includes("pr-review-caller"));
  assert.deepEqual(overrides[component], {
    "components/pr-review/on-pull-request-review-approving-review.yml":
      ".github/workflows/on-pull-request-review.yml",
  });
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

test("every public target with an agent that can publish evidence gets a caller that deletes it", () => {
  const publishers = ["ad-hoc-agent-caller", "pr-unblock-caller", "work-implement-caller"];
  const targets = Object.entries(manifest.targets).filter(
    ([target, { managed }]) =>
      isPublicTarget(target) && managed.some((name) => publishers.includes(name)),
  );
  assert.ok(targets.length > 0);
  for (const [target] of targets) {
    const repository = target.slice("melodic-software/".length);
    assert.ok(Object.hasOwn(DELETE_EVIDENCE_START_MINUTES, repository), target);
  }
});

test("each caller that deletes evidence goes only to its own repository and has its own start minute", () => {
  for (const repository of Object.keys(DELETE_EVIDENCE_START_MINUTES)) {
    const source = deleteEvidenceSource(repository);
    const component = WORKFLOW_CALLERS.find((caller) => caller.source === source).component;
    const target = `melodic-software/${repository}`;
    assert.deepEqual(targetsManaging(component), [target]);
    assert.deepEqual(manifest.targets[target]["dest-overrides"][component], {
      [source]: ".github/workflows/maintenance-delete-evidence.yml",
    });
  }
  const minutes = [
    ...Object.values(DELETE_EVIDENCE_START_MINUTES),
    OWN_DELETE_EVIDENCE_START_MINUTE,
  ];
  assert.equal(new Set(minutes).size, minutes.length);
});

test("the code scan that needs no paid feature goes to every private target", () => {
  assert.deepEqual(
    targetsManaging("security-scan-caller"),
    Object.keys(manifest.targets).filter((target) => !isPublicTarget(target)),
  );
});

test("standards' own copies of the synced callers match their sources", async () => {
  for (const [source, local] of [
    ["pr-check-contract/pr-check-contract.yml", "pr-check-contract.yml"],
  ]) {
    assert.equal(
      await readStandards(`.github/workflows/${local}`),
      await readStandards(`components/${source}`),
      local,
    );
  }
});

test("every target carries the shared automation callers for its visibility", () => {
  const everyTarget = [
    ["pr-review-caller", "pr-approving-review-caller"],
    ["red-main-recovery-caller"],
  ];
  const privateTarget = [["telemetry-schedule-caller"]];
  const targets = Object.entries(manifest.targets);
  assert.ok(targets.length > 0, "expected at least one target");
  for (const [target, definition] of targets) {
    const referenced = [
      ...(definition.managed ?? []),
      ...Object.keys(definition["locally-owned"] ?? {}),
    ];
    const automations = isPublicTarget(target) ? everyTarget : [...everyTarget, ...privateTarget];
    for (const alternatives of automations) {
      assert.ok(
        alternatives.some((component) => referenced.includes(component)),
        `${target} must manage or own one of ${alternatives.join(", ")}`,
      );
    }
  }
});
