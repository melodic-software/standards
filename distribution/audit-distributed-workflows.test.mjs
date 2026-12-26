import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { auditDistributedWorkflows } from "./audit-distributed-workflows.mjs";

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

function renderCaller({ uses = `${REUSABLE}@main`, cacheMode = "    cache-mode: none\n" } = {}) {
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
  uses = `${REUSABLE}@main`,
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
  { caller, destination = "on-red-main-recovery.yml", ciWorkflowsUrl, extraFiles = {}, manifest },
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
  return auditDistributedWorkflows({ root, ciWorkflowsUrl: ciWorkflowsUrl ?? ciWorkflows });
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
    /could not read main from .*no workflow reference was checked.*git says: .*no-such-repository/su,
  );
});

test("a caller that names a missing ref, workflow or action fails", OPTIONS, (t) => {
  const missing = {
    [`${REUSABLE}@no-such-ref`]: /ref no-such-ref does not exist/u,
    [`${REUSABLE.replace("recover", "gone")}@main`]: /gone\.yml does not exist at main/u,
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
          uses: `${REUSABLE.replace("recover", "missing")}@main`,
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
        /components\/opt-in\/on-opt-in-unenrolled\.yml:.*missing\.yml does not exist at main/u.test(
          finding,
        ),
      ),
    );
  },
);
