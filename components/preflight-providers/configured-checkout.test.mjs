import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { git, writeFiles } from "../policy-ratchets/test-repository.mjs";
import { findInCiWorkflows } from "./ci-workflows-checkout.mjs";
import { adviseOnMissingDependency } from "./configured-checkout.mjs";
import { main } from "./provider.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../..");
const FOLDERS_OF_THE_PROVIDERS = ["components", "distribution", "schemas"];
const WORKFLOW = ".github/workflows/ci.yml";

function temporaryFolder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-checkout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function useHookCheckout(t) {
  const repoRoot = temporaryFolder(t);
  const hookCheckout = path.join(repoRoot, ".git/info/lefthook-remotes/standards-main");
  for (const folder of FOLDERS_OF_THE_PROVIDERS) {
    cpSync(path.join(STANDARDS_ROOT, folder), path.join(hookCheckout, folder), {
      recursive: true,
      filter: (source) => path.basename(source) !== "node_modules",
    });
  }
  writeFiles(repoRoot, { [WORKFLOW]: "on: push\njobs: {}\n", "automation.json": "{}" });
  const ciWorkflows = temporaryFolder(t);
  writeFiles(ciWorkflows, {
    "schemas/v1/automation.schema.json": JSON.stringify({ required: ["schemaVersion"] }),
  });
  const check = (checkId, file, configuredDir, env = {}) =>
    spawnSync(
      process.execPath,
      [
        path.join(hookCheckout, "components/preflight-providers/provider.mjs"),
        "check",
        "--repo",
        repoRoot,
        "--check",
        checkId,
        "--files-stdin",
      ],
      {
        input: `${file}\n`,
        encoding: "utf8",
        env: {
          ...process.env,
          CI_WORKFLOWS_DIR: "",
          PREFLIGHT_CI_WORKFLOWS_DIR: ciWorkflows,
          GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR: configuredDir,
          ...env,
        },
      },
    );

  return { repoRoot, check };
}

test("a check that runs the code of CI fails without ci-workflows and says how to get it", (t) => {
  const { check } = useHookCheckout(t);
  const { status, stdout } = check("biome", "automation.json", "");
  assert.equal(status, 1);
  const [{ severity, remediation }] = JSON.parse(stdout).diagnostics;
  assert.equal(severity, "error");
  assert.match(remediation, /lefthook install/u);
});

test("packages come from the configured clone, never from the checked repository", (t) => {
  const { repoRoot, check } = useHookCheckout(t);
  const alone = check("naming-lint", WORKFLOW, "");
  assert.equal(alone.status, 2);
  assert.match(alone.stderr, /Missing standards dependency/u);

  const planted = 'throw new Error("loaded from the checked repository");';
  writeFiles(repoRoot, {
    "node_modules/yaml/index.js": planted,
    "node_modules/ajv/dist/2020.js": planted,
  });
  const yaml = check("naming-lint", WORKFLOW, import.meta.dirname);
  assert.equal(yaml.stderr, "");
  assert.notEqual(yaml.status, 2);

  const ajv = check("automation-schema", "automation.json", import.meta.dirname);
  assert.equal(ajv.stderr, "");
  assert.equal(ajv.status, 1);
  assert.match(ajv.stdout, /must have required property 'schemaVersion'/u);
});

test("the advice for a missing package names the clone that holds the packages", () => {
  assert.equal(adviseOnMissingDependency({}), "Run 'npm ci' inside melodic-software/standards.");
  assert.equal(
    adviseOnMissingDependency({ GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR: import.meta.dirname }),
    `Run 'npm ci' inside ${STANDARDS_ROOT}.`,
  );
});

test("ci-workflows is also found beside the configured clone", (t) => {
  const parent = temporaryFolder(t);
  const rules = "only-in-this-test.json";
  writeFiles(parent, { [`ci-workflows/${rules}`]: "{}" });
  const env = {
    GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR: path.join(
      parent,
      "standards/components/preflight-providers",
    ),
  };
  assert.equal(findInCiWorkflows(rules, env), path.join(parent, "ci-workflows", rules));
  assert.equal(findInCiWorkflows(rules, {}), "");
});

const SCHEMA = "schemas/v1/automation.schema.json";
const accepts = (...keys) =>
  JSON.stringify({
    properties: Object.fromEntries(keys.map((key) => [key, true])),
    additionalProperties: false,
  });

function useOldCloneBesideStandards(t) {
  const { repoRoot, check } = useHookCheckout(t);
  git(repoRoot, "init", "--quiet");
  const parent = temporaryFolder(t);
  const clone = path.join(parent, "standards");
  symlinkSync(STANDARDS_ROOT, clone, "junction");
  writeFiles(parent, { [`ci-workflows/${SCHEMA}`]: accepts("old") });
  writeFiles(repoRoot, { "automation.json": JSON.stringify({ old: 1, new: 1 }) });
  const configured = path.join(clone, "components/preflight-providers");
  const judge = () =>
    check("automation-schema", "automation.json", configured, { PREFLIGHT_CI_WORKFLOWS_DIR: "" });
  return { repoRoot, judge };
}

function assertRefusesTheNewKey({ status, stdout }) {
  assert.equal(status, 1);
  assert.match(stdout, /additional properties \(new\)/u);
}

test("the checkout that lefthook refreshes comes before an old clone beside standards", (t) => {
  const { repoRoot, judge } = useOldCloneBesideStandards(t);
  assertRefusesTheNewKey(judge());

  const refreshed = path.join(repoRoot, ".git/info/lefthook-remotes/ci-workflows-main");
  writeFiles(refreshed, { [SCHEMA]: accepts("old", "new") });
  const { status, stdout, stderr } = judge();
  assert.equal(stderr, "");
  assert.equal(status, 0, stdout);
  assert.equal(findInCiWorkflows(SCHEMA, {}, repoRoot), path.join(refreshed, SCHEMA));
});

test("a branch of ci-workflows is judged by its own files, another repository is not", (t) => {
  const { repoRoot, judge } = useOldCloneBesideStandards(t);
  writeFiles(repoRoot, {
    [SCHEMA]: accepts("old", "new"),
    [`.git/info/lefthook-remotes/ci-workflows-main/${SCHEMA}`]: accepts("old"),
  });
  git(repoRoot, "remote", "add", "origin", "https://github.com/acme/ci-workflows");
  assertRefusesTheNewKey(judge());

  for (const url of [
    "https://github.com/melodic-software/ci-workflows.git",
    "git@github.com:melodic-software/ci-workflows",
  ]) {
    git(repoRoot, "remote", "set-url", "origin", url);
    const { status, stdout } = judge();
    assert.equal(status, 0, `${url}: ${stdout}`);
  }
});

function useFolderWithOnlyGit(t) {
  const folder = temporaryFolder(t);
  const git = process.env.PATH.split(path.delimiter)
    .map((entry) => path.join(entry, "git"))
    .find((file) => existsSync(file));
  symlinkSync(git, path.join(folder, "git"));
  return folder;
}

const TOOL_CASES = [
  ["ruff", "app.py", "mise use -g ruff"],
  ["ty", "app.py", "mise use -g ty"],
  ["go-test", "main.go", "Install Go"],
  ["lychee-offline", "notes.md", "mise use -g lychee"],
  ["comment-lint", "app.py", "Install bash"],
];

for (const [checkId, file, install] of TOOL_CASES) {
  test(`${checkId} fails without its tool and says how to install it`, async (t) => {
    const repoRoot = temporaryFolder(t);
    writeFiles(repoRoot, {
      "automation.json": JSON.stringify({ checks: { languages: ["python"] } }),
      "go.mod": "module example.invalid/app\n",
      [file]: "",
    });
    let stdout = "";
    const status = await main(["check", "--repo", repoRoot, "--check", checkId, "--file", file], {
      env: { PATH: useFolderWithOnlyGit(t) },
      stdout: { write: (chunk) => (stdout += chunk) },
      stderr: process.stderr,
    });
    const { diagnostics } = JSON.parse(stdout);
    assert.equal(status, 1);
    const missing = diagnostics.filter(({ rule }) => rule === "tool-unavailable");
    assert.ok(missing.length > 0, stdout);
    for (const { severity, remediation } of missing) {
      assert.equal(severity, "error");
      assert.ok(remediation.includes(install), remediation);
    }
  });
}
