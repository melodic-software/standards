import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { runManagedFilesGuard } from "./managed-files-guard.mjs";
import { main, SCHEMA_VERSION } from "./provider.mjs";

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
  const dir = mkdtempSync(path.join(os.tmpdir(), "managed-files-guard-test-"));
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

test("managed-files-guard blocks hand-edits to managed paths, foreign issue forms, and broken standards links", async () => {
  const repo = initTempGitRepo({
    ".editorconfig": "root = true\n",
    ".github/ISSUE_TEMPLATE/custom-form.yml": "name: Custom\n",
    "automation.json": JSON.stringify({
      schemaVersion: 1,
      conventions: { standardsRepository: "melodic-software/standards" },
    }),
    "src/app.mjs": "export const ok = true;\n",
  });
  try {
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
      { cwd: repo },
    );

    const cleanIo = captureIo("src/app.mjs\nautomation.json\n");
    const cleanCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
      cleanIo.io,
    );
    assert.equal(cleanCode, 0, cleanIo.read().stdout);
    assert.deepEqual(JSON.parse(cleanIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });

    const badIo = captureIo(".editorconfig\n.github/ISSUE_TEMPLATE/custom-form.yml\n");
    const badCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
      badIo.io,
    );
    assert.equal(badCode, 1);
    const badPayload = JSON.parse(badIo.read().stdout);
    assert.equal(badPayload.schemaVersion, SCHEMA_VERSION);
    assert.ok(
      badPayload.diagnostics.some(
        (d) =>
          d.checkId === "managed-files-guard" &&
          d.rule === "managed-file-edit" &&
          d.file === ".editorconfig" &&
          d.severity === "error",
      ),
      JSON.stringify(badPayload.diagnostics),
    );
    assert.ok(
      badPayload.diagnostics.some(
        (d) =>
          d.checkId === "managed-files-guard" &&
          d.rule === "foreign-issue-template" &&
          d.file === ".github/ISSUE_TEMPLATE/custom-form.yml" &&
          d.severity === "error",
      ),
      JSON.stringify(badPayload.diagnostics),
    );

    writeFileSync(
      path.join(repo, "automation.json"),
      JSON.stringify({
        schemaVersion: 1,
        conventions: { standardsRepository: "other-org/other-standards" },
      }),
      "utf8",
    );
    const badLinkIo = captureIo("automation.json\n");
    const badLinkCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
      badLinkIo.io,
    );
    assert.equal(badLinkCode, 1);
    const badLinkPayload = JSON.parse(badLinkIo.read().stdout);
    assert.ok(
      badLinkPayload.diagnostics.some(
        (d) =>
          d.checkId === "managed-files-guard" &&
          d.rule === "standards-link-mismatch" &&
          d.file === "automation.json" &&
          d.severity === "error",
      ),
      JSON.stringify(badLinkPayload.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("managed-files-guard cleanly no-ops in standards itself, unlisted repos, repos without origin, and when manifest is missing", async () => {
  const repo = initTempGitRepo({ ".editorconfig": "root = true\n" });
  const emptyStandardsRoot = mkdtempSync(path.join(os.tmpdir(), "preflight-no-manifest-"));
  try {
    const noRemoteIo = captureIo(".editorconfig\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        noRemoteIo.io,
      ),
      0,
    );
    assert.deepEqual(JSON.parse(noRemoteIo.read().stdout).diagnostics, []);

    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/melodic-software/standards.git"],
      { cwd: repo },
    );
    const standardsIo = captureIo(".editorconfig\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        standardsIo.io,
      ),
      0,
    );
    assert.deepEqual(JSON.parse(standardsIo.read().stdout).diagnostics, []);

    execFileSync(
      "git",
      ["remote", "set-url", "origin", "https://github.com/octocat/unlisted-repo.git"],
      { cwd: repo },
    );
    const unlistedIo = captureIo(".editorconfig\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        unlistedIo.io,
      ),
      0,
    );
    assert.deepEqual(JSON.parse(unlistedIo.read().stdout).diagnostics, []);

    const missingManifestDiagnostics = await runManagedFilesGuard({
      repoRoot: repo,
      files: [".editorconfig"],
      env: { PREFLIGHT_REPOSITORY: "melodic-software/.github" },
      standardsRoot: emptyStandardsRoot,
    });
    assert.deepEqual(missingManifestDiagnostics, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(emptyStandardsRoot, { recursive: true, force: true });
  }
});

test("managed-files-guard resolves git diff when files is omitted and fails closed on invalid or unresolvable base", async () => {
  const repo = initTempGitRepo({
    ".editorconfig": "root = true\n",
    "src/app.mjs": "export const ok = true;\n",
  });
  const nonGitDir = mkdtempSync(path.join(os.tmpdir(), "preflight-guard-nongit-"));
  try {
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
      { cwd: repo },
    );

    const cleanDiffIo = captureIo("");
    const cleanDiffCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--base", "main"],
      cleanDiffIo.io,
    );
    assert.equal(cleanDiffCode, 0, cleanDiffIo.read().stderr);
    assert.deepEqual(JSON.parse(cleanDiffIo.read().stdout), {
      schemaVersion: SCHEMA_VERSION,
      diagnostics: [],
    });

    execFileSync("git", ["checkout", "-q", "-b", "feat/edit-managed"], { cwd: repo });
    writeFileSync(path.join(repo, ".editorconfig"), "root = false\n", "utf8");
    execFileSync("git", ["add", ".editorconfig"], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "chore: hand-edit managed file"], { cwd: repo });

    const dirtyDiffIo = captureIo("");
    const dirtyDiffCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--base", "main"],
      dirtyDiffIo.io,
    );
    assert.equal(dirtyDiffCode, 1, dirtyDiffIo.read().stderr);
    const dirtyPayload = JSON.parse(dirtyDiffIo.read().stdout);
    assert.ok(
      dirtyPayload.diagnostics.some(
        (d) =>
          d.checkId === "managed-files-guard" &&
          d.rule === "managed-file-edit" &&
          d.file === ".editorconfig" &&
          d.severity === "error",
      ),
      JSON.stringify(dirtyPayload.diagnostics),
    );

    const badBaseIo = captureIo("");
    const badBaseCode = await main(
      [
        "check",
        "--repo",
        repo,
        "--check",
        "managed-files-guard",
        "--base",
        "refs/heads/does-not-exist",
      ],
      badBaseIo.io,
    );
    assert.equal(badBaseCode, 2);
    assert.match(badBaseIo.read().stderr, /git diff against 'refs\/heads\/does-not-exist' failed/);

    const dashBaseIo = captureIo("");
    const dashBaseCode = await main(
      ["check", "--repo", repo, "--check", "managed-files-guard", "--base=--output=/tmp/evil"],
      dashBaseIo.io,
    );
    assert.equal(dashBaseCode, 2);
    assert.match(dashBaseIo.read().stderr, /must not start with '-'/);

    const nonGitIo = captureIo("", { PREFLIGHT_REPOSITORY: "melodic-software/.github" });
    const nonGitCode = await main(
      ["check", "--repo", nonGitDir, "--check", "managed-files-guard"],
      nonGitIo.io,
    );
    assert.equal(nonGitCode, 2);
    assert.match(nonGitIo.read().stderr, /requires a git repository/);

    const emptyRepo = mkdtempSync(path.join(os.tmpdir(), "preflight-guard-unborn-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: emptyRepo });
      execFileSync(
        "git",
        ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
        { cwd: emptyRepo },
      );
      const unbornIo = captureIo("");
      const unbornCode = await main(
        ["check", "--repo", emptyRepo, "--check", "managed-files-guard"],
        unbornIo.io,
      );
      assert.equal(unbornCode, 2);
      assert.match(unbornIo.read().stderr, /could not resolve a git base ref/);
    } finally {
      rmSync(emptyRepo, { recursive: true, force: true });
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(nonGitDir, { recursive: true, force: true });
  }
});
