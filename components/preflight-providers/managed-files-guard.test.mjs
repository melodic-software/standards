import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import test from "node:test";

import { INDEX_RELATIVE_PATH, ROOT } from "../../distribution/dest-paths-index.mjs";
import {
  commitFiles,
  GIT_ENV,
  git,
  removeObject,
  useDirectory,
  usePullRequest,
  useRepository,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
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
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, env: GIT_ENV });
  for (const [relPath, content] of Object.entries(initialFiles)) {
    const full = path.join(dir, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["add", "."], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["commit", "-q", "-m", "chore: initial commit"], { cwd: dir, env: GIT_ENV });
  return dir;
}

const TARGET_ENV = { PREFLIGHT_REPOSITORY: "melodic-software/.github" };
const MANAGED = ".editorconfig";
const FOREIGN = ".github/ISSUE_TEMPLATE/custom-form.yml";
const INITIAL = { [MANAGED]: "root = true\n" };
const COPY = { [MANAGED]: readFileSync(path.join(ROOT, MANAGED), "utf8") };
const SYNC = { [MANAGED]: "root = false\n", [FOREIGN]: "name: Custom\n" };
const REMOTE_MAIN = "refs/remotes/origin/main";

function branchBeforeSync(t) {
  const repo = usePullRequest(t, { base: INITIAL, head: { "feature.txt": "feature\n" } });
  const oldTip = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "main");
  const sync = commitFiles(repo, SYNC);
  git(repo, "update-ref", REMOTE_MAIN, sync);
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", REMOTE_MAIN);
  git(repo, "checkout", "-q", "feature");
  return { repo, oldTip };
}

async function flaggedPaths(repoRoot, files = [MANAGED]) {
  const diagnostics = await runManagedFilesGuard({ repoRoot, files, env: TARGET_ENV });
  return diagnostics.map(({ file }) => file);
}

test("managed-files-guard accepts an exact source copy at github-iac's overridden destination", async (t) => {
  const file = ".github/governance-verify/switches.json";
  const source = readFileSync(
    path.join(ROOT, "components/configuration-switches/switches.json"),
    "utf8",
  );
  const repoRoot = usePullRequest(t, {
    base: { [file]: "{}\n" },
    head: { [file]: source, "value.txt": "first value\n" },
  });
  const env = { PREFLIGHT_REPOSITORY: "melodic-software/github-iac" };
  const files = [file, "value.txt"];
  assert.deepEqual(await runManagedFilesGuard({ repoRoot, files, env }), []);
  assert.deepEqual(await runManagedFilesGuard({ repoRoot, baseRef: "   ", env }), []);
  assert.deepEqual(await runManagedFilesGuard({ repoRoot, baseRef: "main", env }), []);
  writeFiles(repoRoot, { [file]: source.replace("\n", " ") });
  const [edit] = await runManagedFilesGuard({ repoRoot, files, env });
  assert.equal(edit?.file, file);
  assert.match(edit.remediation, /copy the merged source file byte for byte/u);
});

test("managed-files-guard accepts unstaged and staged copies but catches hidden edits", async (t) => {
  const repo = usePullRequest(t, { base: INITIAL, head: {} });
  writeFiles(repo, COPY);
  assert.deepEqual(await flaggedPaths(repo), []);
  git(repo, "add", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), []);
  writeFiles(repo, SYNC);
  git(repo, "add", MANAGED);
  writeFiles(repo, COPY);
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
});

test("managed-files-guard accepts a new copy before and after staging", async (t) => {
  const repo = usePullRequest(t, { base: {}, head: {} });
  writeFiles(repo, COPY);
  assert.deepEqual(await flaggedPaths(repo), []);
  git(repo, "add", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), []);
});

test("managed-files-guard refuses a local copy hiding a hand-edit in HEAD", async (t) => {
  const repo = usePullRequest(t, { base: INITIAL, head: SYNC });
  writeFiles(repo, COPY);
  git(repo, "add", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
  git(repo, "restore", "--staged", "--source=main", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
});

test("managed-files-guard finds a committed edit after staging the original copy", async (t) => {
  const repoRoot = usePullRequest(t, { base: COPY, head: INITIAL });
  writeFiles(repoRoot, COPY);
  git(repoRoot, "add", MANAGED);
  const diagnostics = await runManagedFilesGuard({ repoRoot, baseRef: "main", env: TARGET_ENV });
  assert.deepEqual(
    diagnostics.map(({ file }) => file),
    [MANAGED],
  );
});

test("managed-files-guard finds an edit that exists only in the index", async (t) => {
  const repoRoot = usePullRequest(t, { base: COPY, head: {} });
  writeFiles(repoRoot, INITIAL);
  git(repoRoot, "add", MANAGED);
  writeFiles(repoRoot, COPY);
  const diagnostics = await runManagedFilesGuard({ repoRoot, baseRef: "main", env: TARGET_ENV });
  assert.deepEqual(
    diagnostics.map(({ file }) => file),
    [MANAGED],
  );
});

test("managed-files-guard refuses new source bytes committed with the wrong mode", async (t) => {
  const repo = usePullRequest(t, { base: INITIAL, head: {} });
  git(repo, "config", "core.fileMode", "false");
  writeFiles(repo, COPY);
  git(repo, "add", "--chmod=+x", MANAGED);
  git(repo, "commit", "-qm", "executable copy");
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
  git(repo, "update-index", "--chmod=-x", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
});

test("managed-files-guard uses the indexed mode when core.fileMode is false", async (t) => {
  const file = "dot_local/bin/executable_pages-publish";
  const source = path.join(ROOT, "components/cloud-environment/pages-publish");
  const repoRoot = usePullRequest(t, { base: {}, head: {} });
  const env = { PREFLIGHT_REPOSITORY: "melodic-software/dotfiles" };
  const options = { repoRoot, files: [file], env };
  git(repoRoot, "config", "core.fileMode", "false");
  writeFiles(repoRoot, { [file]: readFileSync(source, "utf8") });
  git(repoRoot, "add", "--chmod=-x", file);
  assert.equal((await runManagedFilesGuard(options))[0]?.rule, "managed-file-edit");
  git(repoRoot, "update-index", "--chmod=+x", file);
  assert.deepEqual(await runManagedFilesGuard(options), []);
});

test("managed-files-guard checks the worktree executable bit when Git tracks it", async (t) => {
  const repo = usePullRequest(t, { base: INITIAL, head: COPY });
  chmodSync(path.join(repo, MANAGED), 0o755);
  const tracksMode = git(repo, "config", "--bool", "core.fileMode") === "true";
  assert.deepEqual(await flaggedPaths(repo), tracksMode ? [MANAGED] : []);
  git(repo, "config", "core.fileMode", "false");
  assert.deepEqual(await flaggedPaths(repo), []);
});

test("managed-files-guard refuses deletion and a symlink to the source", async (t) => {
  const source = path.join(ROOT, MANAGED);
  const repo = usePullRequest(t, { base: INITIAL, head: COPY });
  rmSync(path.join(repo, MANAGED));
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
  writeFiles(repo, { [MANAGED]: { symlink: source } });
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
});

test("managed-files-guard refuses a mode-only change even when the bytes match", async (t) => {
  const repo = usePullRequest(t, { base: COPY, head: {} });
  git(repo, "update-index", "--chmod=+x", MANAGED);
  git(repo, "commit", "-qm", "mode only");
  git(repo, "checkout-index", "-f", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), [MANAGED]);
});

test("managed-files-guard accepts a correction of only the wrong mode", async (t) => {
  const repo = usePullRequest(t, { base: COPY, head: {} });
  git(repo, "update-index", "--chmod=+x", MANAGED);
  git(repo, "commit", "-qm", "wrong mode");
  git(repo, "update-ref", REMOTE_MAIN, "HEAD");
  git(repo, "update-index", "--chmod=-x", MANAGED);
  git(repo, "commit", "-qm", "right mode");
  git(repo, "checkout-index", "-f", MANAGED);
  assert.deepEqual(await flaggedPaths(repo), []);
});

test("managed-files-guard refuses a copy without its source mapping, mode or file", async (t) => {
  const repoRoot = usePullRequest(t, { base: INITIAL, head: SYNC });
  const standardsRoot = useDirectory(t);
  const target = TARGET_ENV.PREFLIGHT_REPOSITORY;
  const index = { schemaVersion: 1, targets: { [target]: [MANAGED] } };
  const options = { repoRoot, standardsRoot, files: [MANAGED], env: TARGET_ENV };
  writeFiles(standardsRoot, {
    [INDEX_RELATIVE_PATH]: JSON.stringify(index),
    [MANAGED]: SYNC[MANAGED],
  });
  assert.equal((await runManagedFilesGuard(options))[0].rule, "managed-file-edit");
  const sources = { [target]: { [MANAGED]: MANAGED } };
  writeFiles(standardsRoot, { [INDEX_RELATIVE_PATH]: JSON.stringify({ ...index, sources }) });
  assert.equal((await runManagedFilesGuard(options))[0]?.rule, "managed-file-edit");
  writeFiles(standardsRoot, {
    [INDEX_RELATIVE_PATH]: readFileSync(path.join(ROOT, INDEX_RELATIVE_PATH), "utf8"),
  });
  rmSync(path.join(standardsRoot, MANAGED));
  assert.equal((await runManagedFilesGuard(options))[0].rule, "managed-file-edit");
});

test("managed-files-guard accepts sync files merged from origin/main via --files-stdin", async (t) => {
  const { repo, oldTip } = branchBeforeSync(t);
  git(repo, "merge", "-q", "--no-edit", "origin/main");
  const paths = git(repo, "diff", "--name-only", `${oldTip}...HEAD`);
  assert.deepEqual(paths.split("\n"), [MANAGED, FOREIGN]);
  const { io, read } = captureIo(paths, TARGET_ENV);
  const code = await main(
    ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
    io,
  );
  const { diagnostics } = JSON.parse(read().stdout);
  assert.deepEqual(
    diagnostics.map(({ rule }) => rule),
    [],
  );
  assert.equal(code, 0);
});

test("managed-files-guard blocks staged, unstaged and committed edits after a sync merge", async (t) => {
  const { repo } = branchBeforeSync(t);
  git(repo, "merge", "-q", "--no-edit", "origin/main");
  const candidates = [MANAGED, FOREIGN];
  writeFiles(repo, INITIAL);
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
  git(repo, "add", MANAGED);
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
  writeFiles(repo, SYNC);
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
  git(repo, "commit", "-qm", "edit managed file");
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
  git(repo, "restore", MANAGED);
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
  writeFiles(repo, SYNC);
  git(repo, "add", MANAGED);
  assert.deepEqual(await flaggedPaths(repo, candidates), [MANAGED]);
});

test("managed-files-guard blocks copying an unmerged sync even when content matches origin/main", async (t) => {
  const { repo } = branchBeforeSync(t);
  commitFiles(repo, SYNC);
  assert.deepEqual(await flaggedPaths(repo, [MANAGED, FOREIGN]), [MANAGED, FOREIGN]);
});

test("managed-files-guard uses the merged sync when origin/main advances beyond it", async (t) => {
  const { repo, oldTip } = branchBeforeSync(t);
  git(repo, "merge", "-q", "--no-edit", "origin/main");
  git(repo, "checkout", "-q", "main");
  git(repo, "update-ref", REMOTE_MAIN, commitFiles(repo, INITIAL));
  git(repo, "checkout", "-q", "feature");
  const diagnostics = await runManagedFilesGuard({
    repoRoot: repo,
    baseRef: oldTip,
    env: TARGET_ENV,
  });
  assert.deepEqual(diagnostics, []);
});

test("managed-files-guard keeps candidates without a repository, default base or readable tree", async (t) => {
  assert.deepEqual(await flaggedPaths(useDirectory(t)), [MANAGED]);
  const { rootDir } = useRepository(t);
  assert.deepEqual(await flaggedPaths(rootDir), [MANAGED]);
  commitFiles(rootDir, INITIAL);
  git(rootDir, "branch", "-m", "feature");
  assert.deepEqual(await flaggedPaths(rootDir), [MANAGED]);
  git(rootDir, "update-ref", REMOTE_MAIN, "HEAD");
  git(rootDir, "checkout", "-q", "--orphan", "unrelated");
  commitFiles(rootDir, { "other.txt": "unrelated\n" });
  assert.deepEqual(await flaggedPaths(rootDir), [MANAGED]);
  git(rootDir, "update-ref", REMOTE_MAIN, "HEAD");
  removeObject(rootDir, "HEAD^{tree}");
  assert.deepEqual(await flaggedPaths(rootDir), [MANAGED]);
});

test("managed-files-guard keeps both ignored and ordinary untracked paths", async (t) => {
  const { rootDir } = useRepository(t);
  const base = commitFiles(rootDir, { ".gitignore": `${MANAGED}\n` });
  git(rootDir, "update-ref", REMOTE_MAIN, base);
  writeFiles(rootDir, SYNC);
  assert.deepEqual(await flaggedPaths(rootDir, [MANAGED, FOREIGN]), [MANAGED, FOREIGN]);
});

test("managed-files-guard keeps both paths when a staged rename restores the base tree", async (t) => {
  const repo = usePullRequest(t, { base: INITIAL, head: {} });
  const renamed = "lefthook.yml";
  git(repo, "config", "status.renames", "copies");
  git(repo, "mv", MANAGED, renamed);
  git(repo, "commit", "-qm", "rename managed file");
  git(repo, "mv", renamed, MANAGED);
  const files = [MANAGED, renamed];
  assert.deepEqual(await flaggedPaths(repo, files), files);
});

test("managed-files-guard aborts file discovery when git merge-base cannot start", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
  });
  process.env.PATH = repoRoot;
  await assert.rejects(
    runManagedFilesGuard({ repoRoot, baseRef: "  main  ", env: TARGET_ENV }),
    /failed to resolve merge-base against 'main'/u,
  );
});

test("managed-files-guard blocks edits on main at and ahead of origin/main", async (t) => {
  const { rootDir } = useRepository(t);
  git(rootDir, "update-ref", REMOTE_MAIN, commitFiles(rootDir, INITIAL));
  writeFiles(rootDir, SYNC);
  const files = [MANAGED, FOREIGN];
  assert.deepEqual(await flaggedPaths(rootDir, files), files);
  git(rootDir, "add", "-A");
  assert.deepEqual(await flaggedPaths(rootDir, files), files);
  git(rootDir, "commit", "-qm", "edit directly on main");
  assert.deepEqual(await flaggedPaths(rootDir, files), files);
});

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
      { cwd: repo, env: GIT_ENV },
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
      { cwd: repo, env: GIT_ENV },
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
      { cwd: repo, env: GIT_ENV },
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
      { cwd: repo, env: GIT_ENV },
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

    execFileSync("git", ["checkout", "-q", "-b", "feat/edit-managed"], { cwd: repo, env: GIT_ENV });
    writeFileSync(path.join(repo, ".editorconfig"), "root = false\n", "utf8");
    execFileSync("git", ["add", ".editorconfig"], { cwd: repo, env: GIT_ENV });
    execFileSync("git", ["commit", "-q", "-m", "chore: hand-edit managed file"], {
      cwd: repo,
      env: GIT_ENV,
    });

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
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: emptyRepo, env: GIT_ENV });
      execFileSync(
        "git",
        ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
        { cwd: emptyRepo, env: GIT_ENV },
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

test("managed-files-guard enforces legacy docs/conventions/source-control.yaml when automation.json omits standardsRepository", async () => {
  const repo = initTempGitRepo({
    "automation.json": JSON.stringify({ schemaVersion: 1 }),
    "docs/conventions/source-control.yaml":
      "convention: conventional\nstandards_repository: melodic-software/standards\n",
  });
  try {
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
      { cwd: repo, env: GIT_ENV },
    );

    const validIo = captureIo("automation.json\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        validIo.io,
      ),
      0,
      validIo.read().stdout,
    );
    assert.deepEqual(JSON.parse(validIo.read().stdout).diagnostics, []);

    writeFileSync(
      path.join(repo, "docs/conventions/source-control.yaml"),
      "standards_repository: other-org/standards\n",
      "utf8",
    );
    const wrongIo = captureIo("docs/conventions/source-control.yaml\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        wrongIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(wrongIo.read().stdout).diagnostics.some(
        (d) =>
          d.rule === "standards-link-missing" && d.file === "docs/conventions/source-control.yaml",
      ),
    );

    writeFileSync(
      path.join(repo, "docs/conventions/source-control.yaml"),
      "standards_repository: melodic-software/standards\nstandards_repository: none\n",
      "utf8",
    );
    const dupIo = captureIo("docs/conventions/source-control.yaml\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        dupIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(dupIo.read().stdout).diagnostics.some(
        (d) =>
          d.rule === "standards-link-missing" && d.file === "docs/conventions/source-control.yaml",
      ),
    );

    rmSync(path.join(repo, "docs/conventions/source-control.yaml"));
    const missingIo = captureIo("automation.json\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        missingIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(missingIo.read().stdout).diagnostics.some(
        (d) =>
          d.rule === "standards-link-missing" && d.file === "docs/conventions/source-control.yaml",
      ),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("managed-files-guard resolves configured alternate convention home from AGENTS.md and CLAUDE.md", async () => {
  const pointerBlock = (dir) =>
    [
      "<!-- BEGIN GENERATED: convention-home -->",
      `Conventions live in \`${dir}\`.`,
      "<!-- END GENERATED: convention-home -->",
      "",
    ].join("\n");

  const repo = initTempGitRepo({
    "AGENTS.md": pointerBlock("eng/conventions"),
    "docs/conventions/source-control.yaml": "standards_repository: melodic-software/standards\n",
    "eng/conventions/source-control.yaml": "standards_repository: melodic-software/standards\n",
  });
  try {
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/melodic-software/.github"],
      { cwd: repo, env: GIT_ENV },
    );

    const validAgentsIo = captureIo("AGENTS.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        validAgentsIo.io,
      ),
      0,
      validAgentsIo.read().stdout,
    );
    assert.deepEqual(JSON.parse(validAgentsIo.read().stdout).diagnostics, []);

    writeFileSync(
      path.join(repo, "eng/conventions/source-control.yaml"),
      "standards_repository: someone-else/standards\n",
      "utf8",
    );
    const wrongCustomIo = captureIo("eng/conventions/source-control.yaml\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        wrongCustomIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(wrongCustomIo.read().stdout).diagnostics.some(
        (d) =>
          d.rule === "standards-link-missing" && d.file === "eng/conventions/source-control.yaml",
      ),
    );

    rmSync(path.join(repo, "eng/conventions/source-control.yaml"));
    const missingCustomIo = captureIo("AGENTS.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        missingCustomIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(missingCustomIo.read().stdout).diagnostics.some(
        (d) =>
          d.rule === "standards-link-missing" && d.file === "eng/conventions/source-control.yaml",
      ),
    );

    rmSync(path.join(repo, "AGENTS.md"));
    mkdirSync(path.join(repo, "custom/rules"), { recursive: true });
    writeFileSync(path.join(repo, "CLAUDE.md"), pointerBlock("custom/rules"), "utf8");
    writeFileSync(
      path.join(repo, "custom/rules/source-control.yaml"),
      "standards_repository: melodic-software/standards\n",
      "utf8",
    );
    const validClaudeIo = captureIo("CLAUDE.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        validClaudeIo.io,
      ),
      0,
      validClaudeIo.read().stdout,
    );
    assert.deepEqual(JSON.parse(validClaudeIo.read().stdout).diagnostics, []);

    writeFileSync(path.join(repo, "CLAUDE.md"), pointerBlock("does-not-exist"), "utf8");
    const missingDirIo = captureIo("CLAUDE.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        missingDirIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(missingDirIo.read().stdout).diagnostics.some(
        (d) => d.rule === "standards-link-missing" && d.file === "CLAUDE.md",
      ),
    );

    rmSync(path.join(repo, "CLAUDE.md"));
    writeFileSync(path.join(repo, "custom/guide.md"), "# Guide\n", "utf8");
    symlinkSync("custom/guide.md", path.join(repo, "AGENTS.md"));
    const badSymlinkIo = captureIo("AGENTS.md\n");
    assert.equal(
      await main(
        ["check", "--repo", repo, "--check", "managed-files-guard", "--files-stdin"],
        badSymlinkIo.io,
      ),
      1,
    );
    assert.ok(
      JSON.parse(badSymlinkIo.read().stdout).diagnostics.some(
        (d) => d.rule === "standards-link-invalid" && d.file === "AGENTS.md",
      ),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
