import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { astGrepAdapter } from "./adapters/ast-grep-adapter.mjs";
import { lineEndingsAdapter, parseGitEolOutput } from "./adapters/line-endings-adapter.mjs";
import { powershellAnalyzerAdapter } from "./adapters/powershell-analyzer-adapter.mjs";
import { parseZizmorJson, zizmorAdapter } from "./adapters/zizmor-adapter.mjs";
import { main } from "./cli.mjs";
import {
  batchPaths,
  createDiagnostic,
  PreflightConfigurationError,
  SKIP_REASONS,
  validatePreflightCheck,
} from "./contracts.mjs";
import { createPreflightRegistry, defaultRegistry } from "./registry.mjs";
import {
  discoverChangedFiles,
  runDescribe,
  runPrPreflightCheck,
  runRepoPreflightChecks,
} from "./runner.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const GOOD_PR_BODY = readFileSync(
  path.join(REPO_ROOT, "components", "pr-convention-policy", "fixtures", "good", "pr-body.md"),
  "utf8",
);

function captureIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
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
  const dir = mkdtempSync(path.join(os.tmpdir(), "repo-preflight-test-"));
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

test("contracts validate adapter structure and normalized diagnostics", () => {
  const diag = createDiagnostic({
    checkId: "runner-roles",
    severity: "error",
    file: ".github/workflows/ci.yml",
    line: 12,
    message: "Bad role",
    remediation: "Use LIGHT",
  });
  assert.deepEqual(diag, {
    checkId: "runner-roles",
    severity: "error",
    file: ".github/workflows/ci.yml",
    line: 12,
    message: "Bad role",
    remediation: "Use LIGHT",
  });

  assert.throws(
    () => validatePreflightCheck({ id: "Bad_Id", profiles: ["fast"], surfaces: ["check"] }),
    PreflightConfigurationError,
  );
  assert.throws(
    () => createDiagnostic({ checkId: "x", severity: "fatal", message: "boom" }),
    PreflightConfigurationError,
  );
});

test("registry supports fast/full profiles, --only, --skip, and fails closed on unknown ids", () => {
  const fastIds = defaultRegistry.select({ surface: "check", profile: "fast" }).map((c) => c.id);
  const fullIds = defaultRegistry.select({ surface: "check", profile: "full" }).map((c) => c.id);

  assert.ok(fastIds.includes("runner-roles"));
  assert.ok(fastIds.includes("actions-lock"));
  assert.ok(fastIds.includes("vars-registry"));
  assert.ok(fastIds.includes("literal-ban"));
  assert.ok(fastIds.includes("policy-ratchets"));
  assert.ok(fastIds.includes("line-endings"));
  assert.ok(fastIds.includes("ast-grep"));
  assert.ok(fastIds.includes("powershell-analyzer"));
  assert.equal(fastIds.includes("zizmor"), false);
  assert.ok(fullIds.includes("zizmor"));
  assert.ok(fullIds.includes("workflow-policies"));

  const onlyZizmor = defaultRegistry
    .select({ surface: "check", profile: "fast", only: ["zizmor"] })
    .map((c) => c.id);
  assert.deepEqual(onlyZizmor, ["zizmor"]);

  const withoutLineEndings = defaultRegistry
    .select({ surface: "check", profile: "fast", skip: ["line-endings"] })
    .map((c) => c.id);
  assert.equal(withoutLineEndings.includes("line-endings"), false);

  assert.throws(
    () => defaultRegistry.select({ surface: "check", profile: "fast", only: ["nonexistent"] }),
    PreflightConfigurationError,
  );
  assert.throws(
    () => defaultRegistry.select({ surface: "check", profile: "fast", only: ["pr-contract"] }),
    PreflightConfigurationError,
  );
  assert.deepEqual(batchPaths(["a.txt", "b.txt", "c.txt"], 12), [["a.txt", "b.txt"], ["c.txt"]]);
});

test("ast-grep adapter matches all 6 rule languages and powershell adapter matches PowerShell extensions", () => {
  const sampleFiles = [
    "src/App.cs",
    "cmd/main.go",
    "tools/check.py",
    "scripts/run.sh",
    "scripts/lib.bash",
    "web/app.js",
    "web/app.mjs",
    "web/app.ts",
    "web/app.tsx",
    "scripts/Setup.ps1",
    "scripts/Rules.psm1",
    "PSScriptAnalyzerSettings.psd1",
    "README.md",
  ];
  assert.deepEqual(astGrepAdapter.matchFiles(sampleFiles), [
    "src/App.cs",
    "cmd/main.go",
    "tools/check.py",
    "scripts/run.sh",
    "scripts/lib.bash",
    "web/app.js",
    "web/app.mjs",
    "web/app.ts",
    "web/app.tsx",
  ]);
  assert.deepEqual(powershellAnalyzerAdapter.matchFiles(sampleFiles), [
    "scripts/Setup.ps1",
    "scripts/Rules.psm1",
    "PSScriptAnalyzerSettings.psd1",
  ]);
});

test("optional adapters return skipped: capability-unavailable cleanly when binaries are absent", async () => {
  const missingEnv = {
    PATH: "",
    AST_GREP_BIN: "/nonexistent/ast-grep-missing",
    PWSH_BIN: "/nonexistent/pwsh-missing",
    ZIZMOR_BIN: "/nonexistent/zizmor-missing",
  };
  const report = await runRepoPreflightChecks({
    repoRoot: REPO_ROOT,
    changed: true,
    files: ["src/App.cs", "scripts/Run.ps1", ".github/workflows/pr-require-checks.yml"],
    only: ["ast-grep", "powershell-analyzer", "zizmor"],
    env: missingEnv,
  });

  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 3);
  for (const check of report.checks) {
    assert.equal(check.status, "skipped", check.checkId);
    assert.equal(check.skipReason, SKIP_REASONS.CAPABILITY_UNAVAILABLE, check.checkId);
    assert.ok(check.remediation && check.remediation.length > 0, check.checkId);
  }
});

test("line-endings and zizmor output parsers map diagnostics cleanly", () => {
  const eolDiagnostics = parseGitEolOutput(
    [
      "i/lf    w/lf    attr/text=auto\tok.txt",
      "i/crlf  w/crlf  attr/\tbad.sh",
      "i/crlf  w/crlf  attr/text eol=crlf\twindows-expected.bat",
      "i/-text w/-text attr/-text\tlogo.png",
    ].join("\0"),
  );
  assert.equal(eolDiagnostics.length, 1);
  assert.equal(eolDiagnostics[0].file, "bad.sh");
  assert.equal(eolDiagnostics[0].checkId, "line-endings");

  const zizmorDiagnostics = parseZizmorJson(
    JSON.stringify([
      {
        ident: "unpinned-uses",
        desc: "unpinned action reference",
        url: "https://docs.zizmor.sh/audits/#unpinned-uses",
        determinations: { severity: "High" },
        locations: [
          {
            symbolic: { key: { Local: { verbatim_path: ".github/workflows/ci.yml" } } },
            concrete: { location: { start_point: { row: 7 } } },
          },
        ],
      },
    ]),
  );
  assert.equal(zizmorDiagnostics.length, 1);
  assert.equal(zizmorDiagnostics[0].file, ".github/workflows/ci.yml");
  assert.equal(zizmorDiagnostics[0].line, 8);
  assert.equal(zizmorDiagnostics[0].severity, "error");
});

test("runner discovers changed files (committed, staged, unstaged, untracked) and batches adapters in parallel", async () => {
  const repo = initTempGitRepo({
    "README.md": "# demo\n",
  });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/demo"], { cwd: repo });
    mkdirSync(path.join(repo, ".github", "workflows"), { recursive: true });
    writeFileSync(
      path.join(repo, ".github", "workflows", "bad-role.yml"),
      [
        "name: Bad Role",
        "on: push",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-24.04",
        "    steps:",
        "      - run: echo hi",
      ].join("\n"),
      "utf8",
    );
    execFileSync("git", ["add", ".github/workflows/bad-role.yml"], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "ci: add workflow"], { cwd: repo });
    writeFileSync(path.join(repo, "untracked.txt"), "hello\n", "utf8");

    const discovered = await discoverChangedFiles({ repoRoot: repo, baseRef: "main" });
    assert.deepEqual(discovered.files, [".github/workflows/bad-role.yml", "untracked.txt"]);

    const report = await runRepoPreflightChecks({
      repoRoot: repo,
      changed: true,
      baseRef: "main",
      only: ["runner-roles", "powershell-analyzer"],
    });
    assert.equal(report.ok, false);
    const runnerRoles = report.checks.find((c) => c.checkId === "runner-roles");
    const pssa = report.checks.find((c) => c.checkId === "powershell-analyzer");
    assert.equal(runnerRoles.status, "failed");
    assert.equal(pssa.status, "skipped");
    assert.equal(pssa.skipReason, SKIP_REASONS.NO_MATCHING_FILES);
    assert.ok(report.diagnostics.some((d) => d.file === ".github/workflows/bad-role.yml"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("custom registry executes matched checks concurrently without hardcoded tool branches", async () => {
  const order = [];
  const fakeRegistry = createPreflightRegistry([
    {
      id: "alpha-check",
      profiles: ["fast"],
      surfaces: ["check"],
      matchFiles: (files) => files.filter((f) => f.endsWith(".txt")),
      probeCapability: async () => ({ available: true }),
      describe: () => ({ summary: "Alpha" }),
      run: async (files) => {
        order.push(`alpha:${files.length}`);
        return [];
      },
    },
    {
      id: "beta-check",
      profiles: ["fast"],
      surfaces: ["check"],
      matchFiles: (files) => files.filter((f) => f.endsWith(".txt")),
      probeCapability: async () => ({
        available: false,
        reason: "missing beta binary",
        remediation: "Install beta",
      }),
      describe: () => ({ summary: "Beta" }),
      run: async () => {
        throw new Error("should not execute when capability unavailable");
      },
    },
  ]);

  const report = await runRepoPreflightChecks({
    repoRoot: REPO_ROOT,
    files: ["notes.txt"],
    registry: fakeRegistry,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(order, ["alpha:1"]);
  assert.equal(report.checks[0].status, "passed");
  assert.equal(report.checks[1].status, "skipped");
  assert.equal(report.checks[1].skipReason, SKIP_REASONS.CAPABILITY_UNAVAILABLE);
});

test("cli describe, pr, and check subcommands work in text and JSON modes", async () => {
  const describeIo = captureIo();
  const describeCode = await main(["describe", "--repo", REPO_ROOT, "--json"], describeIo.io);
  assert.equal(describeCode, 0, describeIo.read().stderr);
  const described = JSON.parse(describeIo.read().stdout);
  assert.equal(described.repoRoot, REPO_ROOT);
  assert.ok(described.prContract !== null);
  assert.ok(described.checks.length >= 10);

  const prPassIo = captureIo();
  const prPassCode = await main(
    [
      "pr",
      "--repo",
      REPO_ROOT,
      "--title",
      "feat(preflight): verify cli",
      "--body",
      GOOD_PR_BODY,
      "--json",
    ],
    prPassIo.io,
  );
  assert.equal(prPassCode, 0, prPassIo.read().stdout);
  assert.equal(JSON.parse(prPassIo.read().stdout).ok, true);

  const prFailIo = captureIo();
  const prFailCode = await main(
    ["pr", "--repo", REPO_ROOT, "--title", "bad title", "--body", "incomplete", "--json"],
    prFailIo.io,
  );
  assert.equal(prFailCode, 1);
  assert.equal(JSON.parse(prFailIo.read().stdout).ok, false);

  const usageIo = captureIo();
  assert.equal(await main(["unknown-subcommand"], usageIo.io), 2);

  assert.ok(runDescribe({ repoRoot: REPO_ROOT }).prContract !== null);
  assert.equal(
    (await runPrPreflightCheck({ repoRoot: REPO_ROOT, title: "feat: ok", body: GOOD_PR_BODY })).ok,
    true,
  );
  assert.equal(lineEndingsAdapter.id, "line-endings");
  assert.equal(zizmorAdapter.id, "zizmor");
});

test("deleted workflow still triggers actions-lock to catch stale lockfile entries", async () => {
  const sampleSha = "a".repeat(40);
  const repo = initTempGitRepo({
    ".github/workflows/ci.yml": [
      "name: CI",
      "on: push",
      "jobs:",
      "  check:",
      "    runs-on: ubuntu-slim",
      "    steps:",
      "      - uses: actions/checkout@v7",
    ].join("\n"),
    ".github/workflows/actions.lock": [
      "version: v0.0.3",
      "workflows:",
      "  .github/workflows/ci.yml:",
      "    - actions/checkout@v7",
      "dependencies:",
      "  actions/checkout@v7:",
      `    commit: sha1-${sampleSha}`,
      "    owner_id: 1",
      "    repo_id: 2",
    ].join("\n"),
  });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/delete-wf"], { cwd: repo });
    unlinkSync(path.join(repo, ".github/workflows/ci.yml"));

    const report = await runRepoPreflightChecks({
      repoRoot: repo,
      changed: true,
      baseRef: "main",
      only: ["actions-lock", "line-endings"],
    });
    assert.equal(report.ok, false);
    const lockCheck = report.checks.find((c) => c.checkId === "actions-lock");
    assert.equal(lockCheck.status, "failed");
    assert.ok(lockCheck.diagnostics.some((d) => d.message.includes("does not exist on disk")));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("optional external adapters fail closed on non-zero execution errors without JSON", async () => {
  const binDir = mkdtempSync(path.join(os.tmpdir(), "preflight-fake-bin-"));
  const repo = initTempGitRepo({
    "src/app.ts": "export const value = 1;\n",
    "scripts/run.ps1": "Write-Output 'hi'\n",
    ".github/workflows/ci.yml":
      "name: CI\non: push\njobs:\n  a:\n    runs-on: ubuntu-slim\n    steps:\n      - run: echo hi\n",
  });
  try {
    const fakeTool = path.join(binDir, "fail-after-version.sh");
    writeFileSync(
      fakeTool,
      '#!/usr/bin/env bash\nif [[ "$1" == "--version" ]]; then echo "fake 1.0.0"; exit 0; fi\necho "fatal runtime error" >&2\nexit 1\n',
      "utf8",
    );
    chmodSync(fakeTool, 0o755);

    const report = await runRepoPreflightChecks({
      repoRoot: repo,
      files: ["src/app.ts", "scripts/run.ps1", ".github/workflows/ci.yml"],
      only: ["ast-grep", "powershell-analyzer", "zizmor"],
      env: {
        ...process.env,
        AST_GREP_BIN: fakeTool,
        PWSH_BIN: fakeTool,
        ZIZMOR_BIN: fakeTool,
      },
    });
    assert.equal(report.ok, false);
    for (const checkId of ["ast-grep", "powershell-analyzer", "zizmor"]) {
      const check = report.checks.find((c) => c.checkId === checkId);
      assert.equal(check.status, "failed", checkId);
      assert.ok(
        check.diagnostics.some((d) => d.message.includes("execution failed")),
        checkId,
      );
    }
  } finally {
    rmSync(binDir, { recursive: true, force: true });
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
      exceptions: { ".github/workflows/pr-demo.yml": "temporary" },
    }),
  });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/drop-exception"], { cwd: repo });
    writeFileSync(
      path.join(repo, ".github/concurrency-policy.json"),
      JSON.stringify({ schemaVersion: 1, exceptions: {} }),
      "utf8",
    );

    const report = await runRepoPreflightChecks({
      repoRoot: repo,
      changed: true,
      baseRef: "main",
      only: ["workflow-policies"],
    });
    assert.equal(report.ok, false);
    const wfCheck = report.checks.find((c) => c.checkId === "workflow-policies");
    assert.equal(wfCheck.status, "failed");
    assert.ok(
      wfCheck.diagnostics.some(
        (d) =>
          d.file === ".github/workflows/pr-demo.yml" && d.message.includes("concurrency-missing"),
      ),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("discoverChangedFiles fails closed on unknown base ref and unrelated history without merge base", async () => {
  const repo = initTempGitRepo({ "README.md": "# demo\n" });
  try {
    await assert.rejects(
      () => discoverChangedFiles({ repoRoot: repo, baseRef: "does-not-exist" }),
      PreflightConfigurationError,
    );

    const badBaseIo = captureIo();
    assert.equal(
      await main(["check", "--repo", repo, "--changed", "--base", "does-not-exist"], badBaseIo.io),
      2,
    );

    execFileSync("git", ["checkout", "-q", "--orphan", "orphan-base"], { cwd: repo });
    writeFileSync(path.join(repo, "orphan.txt"), "x\n", "utf8");
    execFileSync("git", ["add", "orphan.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "chore: orphan"], { cwd: repo });
    execFileSync("git", ["checkout", "-q", "main"], { cwd: repo });

    await assert.rejects(
      () => discoverChangedFiles({ repoRoot: repo, baseRef: "orphan-base" }),
      PreflightConfigurationError,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("discoverChangedFiles resolves repository top-level when invoked from a subdirectory", async () => {
  const repo = initTempGitRepo({ "sub/dir/file.txt": "base\n", "root.txt": "base\n" });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/subdir"], { cwd: repo });
    writeFileSync(path.join(repo, "root.txt"), "changed\n", "utf8");
    const discovered = await discoverChangedFiles({
      repoRoot: path.join(repo, "sub", "dir"),
      baseRef: "main",
    });
    assert.deepEqual(discovered.files, ["root.txt"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("powershell-analyzer enforces built-in PSScriptAnalyzer rules alongside custom rules", async (t) => {
  const probe = await powershellAnalyzerAdapter.probeCapability({ env: process.env });
  if (!probe.available) {
    t.skip("pwsh is not available in this environment");
    return;
  }
  const repo = initTempGitRepo({ "README.md": "# ps\n" });
  try {
    const fixture = path.join(
      REPO_ROOT,
      "components",
      "psscriptanalyzer",
      "fixtures",
      "bad",
      "Violations.ps1.txt",
    );
    copyFileSync(fixture, path.join(repo, "Violations.ps1"));
    const report = await runRepoPreflightChecks({
      repoRoot: repo,
      files: ["Violations.ps1"],
      only: ["powershell-analyzer"],
    });
    const check = report.checks[0];
    if (check.status === "skipped" && check.skipReason === SKIP_REASONS.CAPABILITY_UNAVAILABLE) {
      t.skip("PSScriptAnalyzer module is not installed in this environment");
      return;
    }
    assert.equal(check.status, "failed");
    assert.ok(
      check.diagnostics.some((d) => d.message.includes("PSAvoidUsingCmdletAliases")),
      JSON.stringify(check.diagnostics),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
