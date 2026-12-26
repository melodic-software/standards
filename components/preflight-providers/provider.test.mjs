import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  CHECK_IDS,
  loadManifest,
  main,
  parseFilesInput,
  runCheck,
  SCHEMA_VERSION,
} from "./provider.mjs";

function captureIo(stdinText = "", env = {}) {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdin: Readable.from([stdinText]),
      env,
      stdout: {
        write: (chunk) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

function initTempGitRepo(initialFiles) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-providers-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  for (const [relPath, content] of Object.entries(initialFiles)) {
    const full = path.join(dir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "chore: initial commit"], { cwd: dir });
  return dir;
}

test("manifest.json conforms to preflight.provider.v1 and registers all six org checks", async () => {
  const manifest = await loadManifest();
  assert.equal(manifest.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(
    manifest.providers.map((provider) => provider.id),
    CHECK_IDS,
  );
  for (const provider of manifest.providers) {
    assert.ok(provider.summary.length > 0, provider.id);
    assert.ok(Array.isArray(provider.surfaces) && provider.surfaces.length > 0, provider.id);
    assert.ok(Array.isArray(provider.matchGlobs) && provider.matchGlobs.length > 0, provider.id);
    assert.deepEqual(provider.command, ["node", `\${PROVIDER_DIR}/provider.mjs`], provider.id);
    assert.deepEqual(provider.describeArgs, ["describe", "--repo", `\${REPO_ROOT}`], provider.id);
    assert.deepEqual(
      provider.checkArgs,
      ["check", "--repo", `\${REPO_ROOT}`, "--check", provider.id, "--files-stdin"],
      provider.id,
    );
    assert.ok(provider.timeoutSeconds > 0, provider.id);
  }
  const workflowPolicies = manifest.providers.find((p) => p.id === "workflow-policies");
  assert.equal(workflowPolicies.profile, "full");
  const mergeRisk = manifest.providers.find((p) => p.id === "merge-risk");
  assert.equal(mergeRisk.profile, "fast");
  assert.deepEqual(mergeRisk.surfaces, ["all"]);
});

test("describe emits preflight.provider.v1 JSON with all registered providers", async () => {
  const repo = initTempGitRepo({ "README.md": "# demo\n" });
  try {
    const io = captureIo();
    const code = await main(["describe", "--repo", repo], io.io);
    assert.equal(code, 0, io.read().stderr);
    const payload = JSON.parse(io.read().stdout);
    assert.equal(payload.schemaVersion, SCHEMA_VERSION);
    assert.equal(payload.repoRoot, repo);
    assert.deepEqual(
      payload.providers.map((p) => p.id),
      CHECK_IDS,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("runner-roles reports blocking diagnostic and exits 1, then passes with exit 0 when clean", async () => {
  const repo = initTempGitRepo({
    ".github/workflows/ci.yml": [
      "name: CI",
      "on: push",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  check:",
      "    runs-on: ubuntu-24.04",
      "    steps:",
      "      - run: echo hi",
    ].join("\n"),
  });
  try {
    const badIo = captureIo(".github/workflows/ci.yml\n");
    const badCode = await main(
      ["check", "--repo", repo, "--check", "runner-roles", "--files-stdin"],
      badIo.io,
    );
    assert.equal(badCode, 1);
    const badPayload = JSON.parse(badIo.read().stdout);
    assert.equal(badPayload.schemaVersion, SCHEMA_VERSION);
    assert.ok(badPayload.diagnostics.length > 0);
    assert.equal(badPayload.diagnostics[0].checkId, "runner-roles");
    assert.equal(badPayload.diagnostics[0].severity, "error");
    assert.equal(badPayload.diagnostics[0].file, ".github/workflows/ci.yml");

    writeFileSync(
      path.join(repo, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on: push",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  check:",
        `    runs-on: \${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`,
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo hi",
      ].join("\n"),
      "utf8",
    );
    const okIo = captureIo(".github/workflows/ci.yml\n");
    const okCode = await main(
      ["check", "--repo", repo, "--check", "runner-roles", "--files-stdin"],
      okIo.io,
    );
    assert.equal(okCode, 0, okIo.read().stdout);
    assert.deepEqual(JSON.parse(okIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("runner-roles respects public platform matrices under manifest checkArgs, env visibility, and private enforcement", async () => {
  const repo = initTempGitRepo({
    ".github/workflows/matrix.yml": [
      "name: Platform Matrix",
      "on: push",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  test:",
      "    strategy:",
      "      matrix:",
      "        os: [ubuntu-24.04, windows-2025, macos-26]",
      `    runs-on: \${{ matrix.os }}`,
      "    steps:",
      "      - run: echo hi",
    ].join("\n"),
  });
  try {
    const manifest = await loadManifest();
    const spec = manifest.providers.find((provider) => provider.id === "runner-roles");
    const manifestArgs = spec.checkArgs.map((arg) => arg.replaceAll(`\${REPO_ROOT}`, repo));

    const autoIo = captureIo(".github/workflows/matrix.yml\n");
    assert.equal(await main(manifestArgs, autoIo.io), 0, autoIo.read().stdout);
    const autoPayload = JSON.parse(autoIo.read().stdout);
    assert.equal(autoPayload.diagnostics.length, 1);
    assert.equal(autoPayload.diagnostics[0].severity, "warning");
    assert.equal(autoPayload.diagnostics[0].rule, "runner-role-platform-visibility");

    const publicEnvIo = captureIo(".github/workflows/matrix.yml\n", {
      CI_REPOSITORY_VISIBILITY: "public",
    });
    assert.equal(await main(manifestArgs, publicEnvIo.io), 0, publicEnvIo.read().stdout);
    assert.deepEqual(JSON.parse(publicEnvIo.read().stdout).diagnostics, []);

    const privateIo = captureIo(".github/workflows/matrix.yml\n");
    assert.equal(await main([...manifestArgs, "--visibility", "private"], privateIo.io), 1);
    const privatePayload = JSON.parse(privateIo.read().stdout);
    assert.equal(privatePayload.diagnostics[0].severity, "error");
    assert.equal(privatePayload.diagnostics[0].rule, "runner-role");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("vars-registry detects unregistered vars.<NAME> references in tracked and untracked workflows", async () => {
  const repo = initTempGitRepo({
    ".github/workflows/ci.yml": [
      "name: CI",
      "on: push",
      "jobs:",
      "  check:",
      `    runs-on: \${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`,
      "    steps:",
      `      - run: echo \${{ vars.UNREGISTERED_DEMO_SWITCH }}`,
    ].join("\n"),
  });
  try {
    writeFileSync(
      path.join(repo, ".github/workflows/untracked.yml"),
      [
        "name: Untracked",
        "on: push",
        "jobs:",
        "  check:",
        `    runs-on: \${{ vars.RUNNER_ROLE_LIGHT || 'ubuntu-slim' }}`,
        "    steps:",
        `      - run: echo \${{ vars.UNREGISTERED_UNTRACKED_SWITCH }}`,
      ].join("\n"),
      "utf8",
    );

    const io = captureIo(".github/workflows/ci.yml\n.github/workflows/untracked.yml\n");
    const code = await main(
      ["check", "--repo", repo, "--check", "vars-registry", "--files-stdin"],
      io.io,
    );
    assert.equal(code, 1);
    const payload = JSON.parse(io.read().stdout);
    assert.equal(payload.schemaVersion, SCHEMA_VERSION);
    assert.ok(
      payload.diagnostics.some(
        (d) =>
          d.checkId === "vars-registry" &&
          d.severity === "error" &&
          d.file === ".github/workflows/ci.yml" &&
          d.message.includes("UNREGISTERED_DEMO_SWITCH"),
      ),
      JSON.stringify(payload.diagnostics),
    );
    assert.ok(
      payload.diagnostics.some(
        (d) =>
          d.checkId === "vars-registry" &&
          d.severity === "error" &&
          d.file === ".github/workflows/untracked.yml" &&
          d.message.includes("UNREGISTERED_UNTRACKED_SWITCH"),
      ),
      JSON.stringify(payload.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("literal-ban detects banned literal in matched file and ignores binary files", async () => {
  const repo = initTempGitRepo({
    ".github/workflows/ci.yml":
      "name: CI\non: push\njobs:\n  a:\n    steps:\n      - run: sleep 5\n",
    "assets/logo.png": "sleep 5\n",
  });
  try {
    const binIo = captureIo("assets/logo.png\n");
    assert.equal(
      await main(["check", "--repo", repo, "--check", "literal-ban", "--files-stdin"], binIo.io),
      0,
    );
    assert.deepEqual(JSON.parse(binIo.read().stdout).diagnostics, []);

    const wfIo = captureIo(".github/workflows/ci.yml\n");
    assert.equal(
      await main(["check", "--repo", repo, "--check", "literal-ban", "--files-stdin"], wfIo.io),
      1,
    );
    const payload = JSON.parse(wfIo.read().stdout);
    assert.ok(
      payload.diagnostics.some(
        (d) =>
          d.checkId === "literal-ban" &&
          d.rule === "workflow-shell-sleep" &&
          d.file === ".github/workflows/ci.yml" &&
          d.severity === "error",
      ),
      JSON.stringify(payload.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("policy-ratchets runs cleanly on a clean git repo and skips with info on non-git dirs", async () => {
  const gitRepo = initTempGitRepo({ "README.md": "# clean\n" });
  const nonGitDir = mkdtempSync(path.join(os.tmpdir(), "preflight-providers-nongit-"));
  writeFileSync(path.join(nonGitDir, "README.md"), "# plain\n", "utf8");
  try {
    const gitIo = captureIo("README.md\n");
    const gitCode = await main(
      ["check", "--repo", gitRepo, "--check", "policy-ratchets", "--files-stdin"],
      gitIo.io,
    );
    assert.equal(gitCode, 0, gitIo.read().stdout);
    assert.deepEqual(JSON.parse(gitIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });

    const plainIo = captureIo("README.md\n");
    const plainCode = await main(
      ["check", "--repo", nonGitDir, "--check", "policy-ratchets", "--files-stdin"],
      plainIo.io,
    );
    assert.equal(plainCode, 0);
    const plainPayload = JSON.parse(plainIo.read().stdout);
    assert.equal(plainPayload.diagnostics.length, 1);
    assert.equal(plainPayload.diagnostics[0].severity, "info");
    assert.equal(plainPayload.diagnostics[0].rule, "git-repository-required");
  } finally {
    rmSync(gitRepo, { recursive: true, force: true });
    rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("policy-ratchets auto-resolves default base ref and blocks new monotonic violations under mode auto", async () => {
  const repo = initTempGitRepo({
    "automation.json": JSON.stringify({
      checks: {
        ratchets: {
          mode: "auto",
          maxParams: 3,
        },
      },
    }),
    "src/demo.mjs": "export function demo(a, b, c) {\n  return a + b + c;\n}\n",
  });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/grow-params"], { cwd: repo });
    writeFileSync(
      path.join(repo, "src/demo.mjs"),
      "export function demo(a, b, c, d, e) {\n  return a + b + c + d + e;\n}\n",
      "utf8",
    );
    const io = captureIo("src/demo.mjs\n");
    const code = await main(
      ["check", "--repo", repo, "--check", "policy-ratchets", "--files-stdin"],
      io.io,
    );
    assert.equal(code, 1, io.read().stdout);
    const payload = JSON.parse(io.read().stdout);
    assert.ok(
      payload.diagnostics.some(
        (d) =>
          d.checkId === "policy-ratchets" && d.severity === "error" && d.file === "src/demo.mjs",
      ),
      JSON.stringify(payload.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("workflow-policies retains unchanged workflow findings when concurrency-policy.json changes", async () => {
  const repo = initTempGitRepo({
    ".github/workflows/pr-demo.yml": [
      "name: PR Demo",
      "on:",
      "  pull_request:",
      "    types: [opened]",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  check:",
      "    runs-on: ubuntu-slim",
      "    steps:",
      "      - run: echo hi",
    ].join("\n"),
    ".github/concurrency-policy.json": JSON.stringify({
      schemaVersion: 1,
      exceptions: {},
    }),
  });
  try {
    const io = captureIo(".github/concurrency-policy.json\n");
    const code = await main(
      ["check", "--repo", repo, "--check", "workflow-policies", "--files-stdin"],
      io.io,
    );
    assert.equal(code, 1);
    const payload = JSON.parse(io.read().stdout);
    assert.ok(
      payload.diagnostics.some(
        (d) =>
          d.checkId === "workflow-policies" &&
          d.rule === "concurrency-policy:concurrency-missing" &&
          d.file === ".github/workflows/pr-demo.yml",
      ),
      JSON.stringify(payload.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("merge-risk check exits 0 with advisory diagnostics and never blocks", async () => {
  const repo = initTempGitRepo({ "README.md": "# demo\n" });
  try {
    const emptyIo = captureIo("");
    assert.equal(
      await main(["check", "--repo", repo, "--check", "merge-risk", "--files-stdin"], emptyIo.io),
      0,
    );
    assert.deepEqual(JSON.parse(emptyIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });

    const missingCiIo = captureIo(".github/workflows/ci.yml\n", {
      PREFLIGHT_CI_WORKFLOWS_DIR: path.join(repo, "does-not-exist"),
    });
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "merge-risk", "--files-stdin"],
        missingCiIo.io,
      ),
      0,
    );
    const payload = JSON.parse(missingCiIo.read().stdout);
    assert.equal(payload.schemaVersion, SCHEMA_VERSION);
    assert.equal(payload.diagnostics.length, 1);
    assert.equal(payload.diagnostics[0].checkId, "merge-risk");
    assert.equal(payload.diagnostics[0].rule, "ci-workflows-unavailable");
    assert.equal(payload.diagnostics[0].severity, "info");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("empty stdin returns empty diagnostics with exit 0 and invalid inputs fail closed with exit 2", async () => {
  const repo = initTempGitRepo({ "README.md": "# demo\n" });
  try {
    const emptyIo = captureIo("");
    assert.equal(
      await main(["check", "--repo", repo, "--check", "runner-roles", "--files-stdin"], emptyIo.io),
      0,
    );
    assert.deepEqual(JSON.parse(emptyIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });

    const unknownIo = captureIo("README.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "does-not-exist", "--files-stdin"],
        unknownIo.io,
      ),
      2,
    );
    assert.match(unknownIo.read().stderr, /Unknown check/);

    const escapeIo = captureIo("../outside.yml\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "runner-roles", "--files-stdin"],
        escapeIo.io,
      ),
      2,
    );
    assert.match(escapeIo.read().stderr, /escapes repository root/);

    assert.throws(() => parseFilesInput("/etc/passwd\n", repo), /must be repo-relative/);
    await assert.rejects(
      () => runCheck({ checkId: "runner-roles", repoRoot: repo, visibility: "internal" }),
      /Invalid --visibility/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
