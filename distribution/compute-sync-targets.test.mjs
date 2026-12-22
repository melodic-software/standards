import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse as parseYaml } from "yaml";

import { computeImpactedTargets } from "./compute-sync-targets.mjs";

const MANIFEST = {
  version: 2,
  components: {
    base: { files: { "base.txt": "base.txt" } },
    go: { files: { ".golangci.yml": ".golangci.yml" } },
    launcher: {
      requires: ["runtime"],
      files: { "launcher.js": "tools/launcher.js" },
    },
    runtime: { files: { ".node-version": ".node-version" } },
  },
  targets: {
    "melodic-software/alpha": { managed: ["base", "go"] },
    "melodic-software/beta": { managed: ["base", "runtime", "launcher"] },
    "melodic-software/gamma": { managed: ["base"] },
  },
};

test("workflow_dispatch and schedule preserve full-fleet sweep or explicit targets allowlist", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "schedule",
      inputTargets: "",
      changedFiles: ["go.txt"],
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "", reason: "event:schedule" },
  );
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "workflow_dispatch",
      inputTargets: "melodic-software/alpha",
      changedFiles: [],
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "melodic-software/alpha", reason: "event:workflow_dispatch" },
  );
});

test("push editing a 1-repo component scopes sync to that single target", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: [".golangci.yml"],
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "melodic-software/alpha", reason: "delta:1/3" },
  );
});

test("push editing a component shared by all targets falls back to empty all-targets selector", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["base.txt"],
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "", reason: "all-targets-impacted" },
  );
});

test("push editing a required dependency propagates to targets managing dependent components", () => {
  const manifest = structuredClone(MANIFEST);
  manifest.targets["melodic-software/beta"].managed = ["base", "launcher"];
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: [".node-version"],
      afterManifest: manifest,
    }),
    { run: true, targets: "melodic-software/beta", reason: "delta:1/3" },
  );
});

test("push editing only one target entry in sync-manifest.yml scopes sync to that target", () => {
  const after = structuredClone(MANIFEST);
  after.targets["melodic-software/gamma"].managed.push("go");
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: MANIFEST,
      afterManifest: after,
    }),
    { run: true, targets: "melodic-software/gamma", reason: "delta:1/3" },
  );
});

test("push editing a component definition in sync-manifest.yml scopes sync to targets managing it", () => {
  const after = structuredClone(MANIFEST);
  after.components.go.files[".golangci.yml"] = ".github/standards/.golangci.yml";
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: MANIFEST,
      afterManifest: after,
    }),
    { run: true, targets: "melodic-software/alpha", reason: "delta:1/3" },
  );
});

test("push editing engine/workflow files or with unavailable diff triggers full-fleet sweep", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.mjs"],
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "", reason: "engine-or-workflow-changed" },
  );
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: null,
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "", reason: "diff-unavailable" },
  );
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["distribution/sync-manifest.yml"],
      beforeManifest: null,
      afterManifest: MANIFEST,
    }),
    { run: true, targets: "", reason: "before-manifest-unavailable" },
  );
});

test("push touching only unsynced files skips sync cleanly", () => {
  assert.deepEqual(
    computeImpactedTargets({
      eventName: "push",
      changedFiles: ["README.md"],
      afterManifest: MANIFEST,
    }),
    { run: false, targets: "", reason: "no-impacted-targets" },
  );
});

test("CLI computes delta targets from real git diff between commits", (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "compute-sync-targets-"));
  const gitConfig = path.join(temp, "gitconfig");
  writeFileSync(gitConfig, "", "utf8");
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  const repo = path.join(temp, "repo");
  mkdirSync(path.join(repo, "distribution"), { recursive: true });
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (args) => execFileSync("git", args, { cwd: repo, env: gitEnv, encoding: "utf8" });

  git(["init", "-q", "-b", "main"]);
  writeFileSync(
    path.join(repo, "distribution", "sync-manifest.yml"),
    `version: 2
components:
  base:
    files:
      base.txt: base.txt
  go:
    files:
      go.yml: go.yml
targets:
  melodic-software/alpha:
    managed:
      - base
      - go
  melodic-software/beta:
    managed:
      - base
`,
    "utf8",
  );
  writeFileSync(path.join(repo, "base.txt"), "v1\n", "utf8");
  writeFileSync(path.join(repo, "go.yml"), "v1\n", "utf8");
  git(["add", "."]);
  git(["commit", "-q", "-m", "initial"]);
  const beforeSha = git(["rev-parse", "HEAD"]).trim();

  writeFileSync(path.join(repo, "go.yml"), "v2\n", "utf8");
  git(["add", "go.yml"]);
  git(["commit", "-q", "-m", "update go"]);
  const afterSha = git(["rev-parse", "HEAD"]).trim();

  const outputFile = path.join(temp, "github-output.txt");
  const scriptPath = path.join(import.meta.dirname, "compute-sync-targets.mjs");
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...gitEnv,
      EVENT_NAME: "push",
      BEFORE_SHA: beforeSha,
      AFTER_SHA: afterSha,
      GITHUB_OUTPUT: outputFile,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(outputFile, "utf8"), "run=true\ntargets=melodic-software/alpha\n");
});

test("the sync workflow triggers on every file the manifest distributes", () => {
  const readYaml = (relative) =>
    parseYaml(readFileSync(new URL(`../${relative}`, import.meta.url), "utf8"));
  const { components } = readYaml("distribution/sync-manifest.yml");
  const { paths } = readYaml(".github/workflows/maintenance-sync-standards.yml").on.push;
  const sources = Object.values(components).flatMap(({ files }) => Object.keys(files ?? {}));
  const triggers = (source) =>
    paths.some((glob) =>
      glob.endsWith("/**") ? source.startsWith(glob.slice(0, -2)) : glob === source,
    );
  const untriggered = sources.filter((source) => !triggers(source));

  assert.ok(sources.length > 0);
  assert.deepEqual(
    untriggered,
    [],
    "Add these files to push.paths in .github/workflows/maintenance-sync-standards.yml, or a change to them never reaches the other repositories.",
  );
});
