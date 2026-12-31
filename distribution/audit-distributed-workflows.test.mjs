import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse, stringify } from "yaml";

import {
  auditDistributedWorkflows,
  auditRecoveryContracts,
} from "./audit-distributed-workflows.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const REUSABLE = "melodic-software/ci-workflows/.github/workflows/recover.yml";
const MISSING_LINTERS = ["actionlint", "zizmor"].filter(
  (linter) => spawnSync(linter, ["--version"]).error,
);
const OPTIONS = {
  skip: !process.env.CI && MISSING_LINTERS.length > 0 && `not installed: ${MISSING_LINTERS}`,
};

function git(cwd, ...args) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

function writeFile(root, relativePath, content) {
  const file = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function renderCaller({ uses = `${REUSABLE}@v1`, cacheMode = "    cache-mode: none\n" } = {}) {
  return `name: Recover
on:
  workflow_run:
    workflows: [Checks]
    types: [completed]
    branches: [main]
permissions: {}
jobs:
  recover:
    name: Recover
    permissions:
      contents: read
${cacheMode}    uses: ${uses}
`;
}

function renderOptInCaller({
  uses = `${REUSABLE}@v1`,
  cacheMode = "    cache-mode: none\n",
  secrets = "",
} = {}) {
  return `name: Opt In
on:
  pull_request:
    types: [labeled]
  workflow_dispatch:
permissions: {}
jobs:
  opt-in:
    name: Opt In
    permissions:
      contents: read
${cacheMode}    uses: ${uses}
${secrets}`;
}

function audit(
  t,
  {
    caller,
    destination = "on-red-main-recovery.yml",
    ciWorkflowsUrl,
    extraFiles = {},
    manifest,
    fleetRoot,
  },
) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "distributed-workflows-test-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const ciWorkflows = path.join(scratch, "ci-workflows");
  writeFile(ciWorkflows, ".github/workflows/recover.yml", "on: workflow_call\n");
  git(ciWorkflows, "init", "--quiet", "--initial-branch=main");
  git(ciWorkflows, "add", ".");
  git(
    ciWorkflows,
    ...["-c", "user.name=Test", "-c", "user.email=test@example.invalid"],
    ...["-c", "commit.gpgsign=false", "commit", "--quiet", "--message=seed"],
  );
  git(ciWorkflows, "update-ref", "refs/tags/v1", "HEAD");

  const root = path.join(scratch, "standards");
  for (const config of [".github/actionlint.yaml", ".github/zizmor.yaml"]) {
    writeFile(root, config, fs.readFileSync(path.join(ROOT, config)));
  }
  if (caller !== undefined) {
    writeFile(root, "components/recovery/caller-fleet.yml", caller);
  }
  for (const [relativePath, content] of Object.entries(extraFiles)) {
    writeFile(root, relativePath, content);
  }
  writeFile(
    root,
    "distribution/sync-manifest.yml",
    manifest ??
      `components:
  recovery:
    files:
      components/recovery/caller-fleet.yml: .github/workflows/caller-fleet.yml
targets:
  example/one:
    managed: [recovery]
    dest-overrides:
      recovery:
        components/recovery/caller-fleet.yml: .github/workflows/${destination}
  example/two:
    locally-owned: [recovery]
`,
  );
  return auditDistributedWorkflows({
    root,
    ciWorkflowsUrl: ciWorkflowsUrl ?? ciWorkflows,
    fleetRoot,
  });
}

test("a caller is audited under the name that a repository receives", OPTIONS, (t) => {
  assert.deepEqual(audit(t, { caller: renderCaller() }), {
    sources: ["components/recovery/caller-fleet.yml"],
    findings: [],
  });
});

test("a caller without a cache-mode fails", OPTIONS, (t) => {
  const { findings } = audit(t, { caller: renderCaller({ cacheMode: "" }) });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /cache-call-unrestricted/u);
  assert.match(
    findings[0],
    /on-red-main-recovery\.yml is components\/recovery\/caller-fleet\.yml/u,
  );
});

test("a workflow_run caller that the shared zizmor config does not name fails", OPTIONS, (t) => {
  const { findings } = audit(t, { caller: renderCaller(), destination: "on-new-event.yml" });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /dangerous-triggers/u);
  assert.match(findings[0], /add its delivered file name to \.github\/zizmor\.yaml/u);
});

test("an inline ignore fails, with or without a reason", OPTIONS, (t) => {
  for (const reason of ["", " runs no outside code"]) {
    const caller = renderCaller().replace(
      "on:\n",
      `on: # zizmor: ignore[dangerous-triggers]${reason}\n`,
    );
    const { findings } = audit(t, { caller, destination: "on-new-event.yml" });
    assert.equal(findings.length, 1);
    assert.match(findings[0], /caller-fleet\.yml:2: an inline zizmor ignore/u);
  }
});

test("a repository that cannot be read stops the audit with git's own error", OPTIONS, (t) => {
  const ciWorkflowsUrl = path.join(os.tmpdir(), "no-such-repository.git");
  assert.throws(
    () => audit(t, { caller: renderCaller(), ciWorkflowsUrl }),
    /could not read v1 from .*no workflow reference was checked.*git says: .*no-such-repository/su,
  );
});

test("a caller that names a missing ref, workflow or action fails", OPTIONS, (t) => {
  const missing = {
    [`${REUSABLE}@no-such-ref`]: /ref no-such-ref does not exist/u,
    [`${REUSABLE.replace("recover", "gone")}@v1`]: /gone\.yml does not exist at v1/u,
  };
  for (const [uses, problem] of Object.entries(missing)) {
    const { findings } = audit(t, { caller: renderCaller({ uses }) });
    assert.equal(findings.length, 1);
    assert.match(findings[0], problem);
  }

  const action = "melodic-software/ci-workflows/.github/actions/gone@main";
  const steps = {
    alone: `      - name: Recover\n        uses: ${action}\n`,
    parallel: `      - parallel:\n          - name: Recover\n            uses: ${action}\n`,
  };
  for (const step of Object.values(steps)) {
    const { findings } = audit(t, {
      caller: `name: Recover
on: push
permissions: {}
jobs:
  recover:
    name: Recover
    runs-on: ubuntu-slim
    timeout-minutes: 5
    steps:
${step}`,
    });
    assert.equal(findings.length, 1);
    assert.match(findings[0], /\.github\/actions\/gone does not exist at main/u);
  }
});

const OPT_IN_MANIFEST = `components:
  editorconfig:
    files:
      .editorconfig: .editorconfig
  opt-in-locally-owned:
    files:
      components/opt-in/on-opt-in-local.yml: .github/workflows/on-opt-in-local.yml
  opt-in-unenrolled:
    files:
      components/opt-in/on-opt-in-unenrolled.yml: ./.github/workflows/on-opt-in-unenrolled.yml
targets:
  example/one:
    managed: [editorconfig]
    locally-owned:
      opt-in-locally-owned:
        reason: hosts the reusable workflow itself
`;

test("zero-managed opt-in workflow components pass when valid", OPTIONS, (t) => {
  assert.deepEqual(
    audit(t, {
      extraFiles: {
        ".editorconfig": "root = true\n",
        "components/opt-in/on-opt-in-local.yml": renderOptInCaller(),
        "components/opt-in/on-opt-in-unenrolled.yml": renderOptInCaller(),
      },
      manifest: OPT_IN_MANIFEST,
    }),
    {
      sources: [
        "components/opt-in/on-opt-in-local.yml",
        "components/opt-in/on-opt-in-unenrolled.yml",
      ],
      findings: [],
    },
  );
});

test(
  "zero-managed opt-in workflow components fail on linter, ignore, and reference violations",
  OPTIONS,
  (t) => {
    const { sources, findings } = audit(t, {
      extraFiles: {
        ".editorconfig": "root = true\n",
        "components/opt-in/on-opt-in-local.yml": renderOptInCaller({
          secrets: "    secrets: inherit\n",
        }),
        "components/opt-in/on-opt-in-unenrolled.yml": renderOptInCaller({
          uses: `${REUSABLE.replace("recover", "missing")}@v1`,
        }).replace("on:\n", "on: # zizmor: ignore[dangerous-triggers]\n"),
      },
      manifest: OPT_IN_MANIFEST,
    });
    assert.deepEqual(sources, [
      "components/opt-in/on-opt-in-local.yml",
      "components/opt-in/on-opt-in-unenrolled.yml",
    ]);
    assert.equal(findings.length, 3);
    assert.ok(
      findings.some(
        (finding) =>
          /secrets-inherit/u.test(finding) &&
          /on-opt-in-local\.yml is components\/opt-in\/on-opt-in-local\.yml/u.test(finding),
      ),
    );
    assert.ok(
      findings.some((finding) =>
        /components\/opt-in\/on-opt-in-unenrolled\.yml:2: an inline zizmor ignore/u.test(finding),
      ),
    );
    assert.ok(
      findings.some((finding) =>
        /components\/opt-in\/on-opt-in-unenrolled\.yml:.*missing\.yml does not exist at v1/u.test(
          finding,
        ),
      ),
    );
  },
);

const RECOVERY = "red-main-recovery-caller";
const SHARED_CALLER = "automation-event-caller";
const GATE = ".github/workflows/pr-require-checks.yml";
const LISTENER = ".github/workflows/on-red-main-recovery.yml";
const RULESETS =
  "melodic-software/github-iac/.github/governance-verify/manifest/repository-rulesets";
const QUEUE = { "merge-queue": { enforcement: "active" } };
const MANAGED = "melodic-software/.github";
const GO_REPO = "melodic-software/gh-preflight";
const STALE = "Uses local Go CI workflow instead of PR Require Checks";
const MANIFEST = "distribution/sync-manifest.yml";
const PUSH_GATE = "name: PR Require Checks\non: {pull_request: {}, push: {branches: [main]}}\n";
const GATE_FIXTURE = `name: PR Require Checks
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  merge_group:
    types: [checks_requested]
  schedule:
    - cron: '47 7 * * 1'
jobs:
  detect:
    steps:
      - uses: melodic-software/ci-workflows/.github/actions/detect-earlier-pass@main
  ci-status:
    name: CI Status
    steps:
      - uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/report-ci-status@main
        with:
          draft: refuse
          options-json: |
            {
              "earlier-pass-job":"detect",
              "needs-status": \${{ toJSON(needs) }},
              "scope-outputs": {"unit": "\${{ needs.detect.outputs.unit }}"}
            }
`;

function fleetFixture(t) {
  const fleetRoot = fs.mkdtempSync(path.join(os.tmpdir(), "recovery-fleet-"));
  t.after(() => fs.rmSync(fleetRoot, { recursive: true, force: true }));
  const manifest = parse(fs.readFileSync(path.join(ROOT, MANIFEST), "utf8"));
  const push = new Set(["control-hub", "tools"]);
  const disabled = new Set(["azure-iac", "tools", "ci-workflows"]);
  writeFile(fleetRoot, `${RULESETS}/standards.json`, JSON.stringify(QUEUE));
  for (const [slug, target] of Object.entries(manifest.targets)) {
    const repo = path.basename(slug);
    if (!push.has(repo)) writeFile(fleetRoot, `${RULESETS}/${repo}.json`, JSON.stringify(QUEUE));
    writeFile(fleetRoot, `${slug}/${GATE}`, push.has(repo) ? PUSH_GATE : GATE_FIXTURE);
    const capabilities = disabled.has(repo) ? { "recover-red-main": { enabled: false } } : {};
    writeFile(fleetRoot, `${slug}/automation.json`, JSON.stringify({ capabilities }));
    const caller = [RECOVERY, SHARED_CALLER].find((name) => target.managed.includes(name));
    for (const [source, destination] of Object.entries(manifest.components[caller]?.files ?? {})) {
      const listener = fs.readFileSync(path.join(ROOT, source), "utf8");
      writeFile(fleetRoot, `${slug}/${destination}`, listener);
    }
  }
  return { root: ROOT, manifest, fleetRoot };
}

test("the distribution audit reports each recovery violation", OPTIONS, async (t) => {
  const { manifest, fleetRoot } = fleetFixture(t);
  const source = "components/recovery/caller-fleet.yml";
  manifest.components = {
    [RECOVERY]: { files: { [source]: LISTENER } },
    [SHARED_CALLER]: manifest.components[SHARED_CALLER],
  };
  const [[sharedSource, sharedDestination]] = Object.entries(
    manifest.components[SHARED_CALLER].files,
  );
  const sharedCaller = fs.readFileSync(path.join(ROOT, sharedSource), "utf8");
  manifest.targets = {
    [MANAGED]: { managed: [RECOVERY] },
    [GO_REPO]: { "locally-owned": { [RECOVERY]: { reason: STALE } } },
  };
  const caller = renderCaller().replace("[Checks]", "[PR Require Checks]");
  const brokenGate = parse(GATE_FIXTURE);
  delete brokenGate.on.schedule;
  brokenGate.jobs["ci-status"].steps[0].with.draft = "allow";
  writeFile(fleetRoot, `${MANAGED}/${GATE}`, stringify(brokenGate));
  const { findings } = audit(t, {
    caller,
    fleetRoot,
    manifest: stringify(manifest),
    extraFiles: {
      [GATE]: GATE_FIXTURE,
      [sharedSource]: sharedCaller,
      [sharedDestination]: sharedCaller,
      "automation.json": "{}",
    },
  });
  const errors = findings.join("\n");
  for (const [issue, pattern] of Object.entries({
    "stale reason": /gh-preflight.*stale.*PR Require Checks/u,
    "missing schedule": /melodic-software\/\.github:.*schedule/u,
    "missing managed listener": /melodic-software\/\.github:.*missing.*on-red-main-recovery/u,
    "draft reuse": /melodic-software\/\.github:.*draft: refuse/u,
  })) {
    await t.test(issue, () => assert.match(errors, pattern));
  }
});

test("all manifest targets and the local source produce stable recovery rows", (t) => {
  const fixture = fleetFixture(t);
  const result = auditRecoveryContracts(fixture);
  assert.deepEqual(result.findings, []);
  const { rows } = result;
  assert.equal(rows.length, Object.keys(fixture.manifest.targets).length + 1);
  const byState = Object.groupBy(rows, (row) => row.state);
  assert.equal(rows.filter((row) => row.mode === "push").length, 2);
  assert.equal(byState.disabled.length, 4);
  assert.deepEqual(
    byState.absent.map((row) => row.repository),
    ["melodic-software/asset-library", "melodic-software/pr-pipeline-sandbox"],
  );
  assert.equal(
    byState.enabled.length,
    rows.length - byState.disabled.length - byState.absent.length,
  );
  assert.deepEqual(
    rows.filter((row) => row.sync === "local").map((row) => row.repository),
    ["melodic-software/standards"],
  );
  fixture.manifest.targets = Object.fromEntries(Object.entries(fixture.manifest.targets).reverse());
  assert.equal(JSON.stringify(auditRecoveryContracts(fixture)), JSON.stringify(result));
});

test("the Go gate receives the review caller and the shared automation caller", () => {
  const { targets } = parse(fs.readFileSync(path.join(ROOT, MANIFEST), "utf8"));
  for (const caller of ["pr-review-caller", SHARED_CALLER]) {
    assert.ok(targets[GO_REPO].managed.includes(caller), caller);
  }
});

test("the shared caller must listen to the finished gate runs of every branch", (t) => {
  const fixture = fleetFixture(t);
  const [[source, destination]] = Object.entries(fixture.manifest.components[SHARED_CALLER].files);
  const text = fs.readFileSync(path.join(ROOT, source), "utf8");
  const findingsAfter = (change) => {
    const caller = parse(text);
    Object.assign(caller.on.workflow_run, change);
    writeFile(fixture.fleetRoot, `${GO_REPO}/${destination}`, stringify(caller));
    const { findings } = auditRecoveryContracts(fixture);
    return findings.filter((finding) => finding.includes("listen for"));
  };
  assert.deepEqual(findingsAfter({}), []);
  for (const change of [
    { workflows: ["On Pull Request Review"] },
    { types: ["requested"] },
    { branches: ["main"] },
    { "branches-ignore": ["main"] },
  ]) {
    const findings = findingsAfter(change);
    assert.equal(findings.length, 1, JSON.stringify(change));
    assert.match(findings[0], /on every branch/u);
  }
});

test("an override selects the delivered listener and exposes byte drift even when disabled", (t) => {
  const fixture = fleetFixture(t);
  const { manifest, fleetRoot } = fixture;
  const [source] = Object.keys(manifest.components[SHARED_CALLER].files);
  const override = ".github/workflows/custom-recovery.yml";
  manifest.targets[MANAGED]["dest-overrides"] = { [SHARED_CALLER]: { [source]: override } };
  writeFile(
    fleetRoot,
    `${MANAGED}/${override}`,
    `${fs.readFileSync(path.join(ROOT, source), "utf8")}\n`,
  );
  writeFile(
    fleetRoot,
    `${MANAGED}/automation.json`,
    '{"capabilities":{"recover-red-main":{"enabled":false}}}',
  );
  const { rows, findings } = auditRecoveryContracts(fixture);
  const row = rows.find(({ repository }) => repository === MANAGED);
  assert.equal(row.state, "disabled");
  assert.equal(row.sync, "drift");
  assert.match(findings.join("\n"), /custom-recovery\.yml.*drift/u);
});

test("a mismatched gate, wrong event family and blank opt-out are findings", (t) => {
  const fixture = fleetFixture(t);
  const { manifest, fleetRoot } = fixture;
  manifest.targets[GO_REPO] = { "locally-owned": { [RECOVERY]: { reason: " " } } };
  writeFile(
    fleetRoot,
    `${MANAGED}/${GATE}`,
    "name: Other\non: {pull_request: {}, push: {branches: [main]}}",
  );
  writeFile(fleetRoot, `melodic-software/tools/${GATE}`, GATE_FIXTURE);
  const errors = auditRecoveryContracts(fixture).findings.join("\n");
  assert.match(errors, /gh-preflight.*reason/u);
  assert.match(errors, /melodic-software\/\.github:.*PR Require Checks/u);
  assert.match(errors, /melodic-software\/\.github:.*merge_group/u);
  assert.match(errors, /melodic-software\/tools.*push.*main/u);
});

test("only a refusing CI Status bound to the detector can attest a reusable pass", (t) => {
  const fixture = fleetFixture(t);
  const { fleetRoot } = fixture;
  const gate = GATE_FIXTURE.replaceAll("melodic-software/ci-workflows/", "$/").replaceAll(
    "@main",
    "",
  );
  writeFile(
    fleetRoot,
    `${MANAGED}/${GATE}`,
    gate
      .replace("draft: refuse", "draft: allow")
      .replace(
        "      - uses: $/.github/actions/detect-earlier-pass",
        "      - parallel:\n          - uses: $/.github/actions/detect-earlier-pass\n            with: {draft: refuse}",
      ),
  );
  writeFile(
    fleetRoot,
    `${GO_REPO}/${GATE}`,
    gate.replace(", ready_for_review", "").replace('"detect"', '"wrong","fail-on-draft":false'),
  );
  const errors = auditRecoveryContracts(fixture).findings.join("\n");
  assert.match(errors, /melodic-software\/\.github:.*draft: refuse/u);
  assert.match(errors, /gh-preflight.*earlier-pass-job/u);
  assert.match(errors, /gh-preflight.*fail-on-draft/u);
  assert.match(errors, /gh-preflight.*ready_for_review/u);
});

test("an incomplete snapshot cannot report an enabled listener or discard a repository", (t) => {
  const fixture = fleetFixture(t);
  writeFile(
    fixture.fleetRoot,
    `${MANAGED}/automation.json`,
    '{"capabilities":{"recover-red-main":{"enabled":null}}}',
  );
  writeFile(
    fixture.fleetRoot,
    `${GO_REPO}/${GATE}`,
    GATE_FIXTURE.replace("47 7 * * 1", "missing").replace("  schedule:", "  push: {}\n  schedule:"),
  );
  const { rows, findings } = auditRecoveryContracts(fixture);
  assert.equal(rows.length, Object.keys(fixture.manifest.targets).length + 1);
  assert.equal(rows.find((row) => row.repository === MANAGED).state, "unknown");
  assert.match(findings.join("\n"), /melodic-software\/\.github:.*recover-red-main.enabled/u);
  assert.match(findings.join("\n"), /gh-preflight.*push/u);
  assert.match(findings.join("\n"), /gh-preflight.*cron/u);
});
