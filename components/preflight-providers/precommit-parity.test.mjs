import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import {
  filterExcludedFiles,
  getToolExcludeGlobs,
  isRunCheckEnabled,
  loadRepoAutomation,
} from "./automation-config.mjs";
import { runAutomationSchema } from "./automation-schema.mjs";
import { buildLayeredBiomeConfig, parseBiomeJsonOutput, runBiomeCheck } from "./biome-check.mjs";
import { parseCommentHygieneOutput, runCommentHygiene } from "./comment-hygiene.mjs";
import { parseCommentLintStderr, runCommentLint } from "./comment-lint.mjs";
import { runExecBit } from "./exec-bit.mjs";
import { parseKnipJsonOutput } from "./knip-check.mjs";
import { parseLycheeJsonOutput, runLycheeOffline } from "./lychee-offline.mjs";
import { runMaxFileLines } from "./max-file-lines.mjs";
import { parseContentScanStderr, runPreCommitContent } from "./pre-commit-content.mjs";
import { runCheck } from "./provider.mjs";
import { parseRuffJsonOutput, runRuffCheck } from "./ruff-check.mjs";
import { parseTyConciseOutput, runTyCheck } from "./ty-check.mjs";

function initGitRepo(initialFiles) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-precommit-parity-"));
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

test("automation-config layers check-defaults.json with repo automation.json overrides", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-auto-cfg-"));
  try {
    writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({
        checks: {
          runChecks: { execBit: false },
          staticAnalysis: {
            tools: {
              ty: { exclude: [{ glob: "generated/**" }] },
            },
          },
        },
      }),
      "utf8",
    );
    const auto = loadRepoAutomation(dir);
    assert.equal(auto.present, true);
    assert.equal(isRunCheckEnabled(auto, "execBit"), false);
    assert.equal(isRunCheckEnabled(auto, "ty"), true);
    assert.equal(isRunCheckEnabled(auto, "lycheeOffline"), true);
    const excludes = getToolExcludeGlobs(auto, "ty");
    assert.deepEqual(excludes, ["generated/**"]);
    assert.deepEqual(filterExcludedFiles(["src/app.py", "generated/schema.py"], excludes), [
      "src/app.py",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exec-bit flags tracked 100644 and untracked non-executable shebang scripts, passes when +x", async () => {
  const repo = initGitRepo({
    "scripts/bad.sh": "#!/usr/bin/env bash\necho hi\n",
    "scripts/lib.sh": "# shellcheck shell=bash\necho sourced\n",
  });
  try {
    writeFileSync(path.join(repo, "scripts/untracked.sh"), "#!/bin/sh\necho new\n", "utf8");
    chmodSync(path.join(repo, "scripts/untracked.sh"), 0o644);

    const findings = await runExecBit({
      repoRoot: repo,
      files: ["scripts/bad.sh", "scripts/lib.sh", "scripts/untracked.sh"],
    });
    assert.equal(findings.length, 2);
    assert.deepEqual(
      findings.map((f) => f.file).sort((a, b) => a.localeCompare(b)),
      ["scripts/bad.sh", "scripts/untracked.sh"],
    );
    assert.ok(findings.every((f) => f.severity === "error" && f.rule === "shebang-not-executable"));

    chmodSync(path.join(repo, "scripts/bad.sh"), 0o755);
    execFileSync("git", ["update-index", "--chmod=+x", "scripts/bad.sh"], {
      cwd: repo,
      env: GIT_ENV,
    });
    chmodSync(path.join(repo, "scripts/untracked.sh"), 0o755);

    const clean = await runExecBit({
      repoRoot: repo,
      files: ["scripts/bad.sh", "scripts/lib.sh", "scripts/untracked.sh"],
    });
    assert.deepEqual(clean, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("exec-bit respects automation.json checks.runChecks.execBit = false", async () => {
  const repo = initGitRepo({
    "automation.json": JSON.stringify({ checks: { runChecks: { execBit: false } } }),
    "scripts/bad.sh": "#!/bin/sh\necho hi\n",
  });
  try {
    const findings = await runExecBit({ repoRoot: repo, files: ["scripts/bad.sh"] });
    assert.deepEqual(findings, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("pre-commit-content detects hardcoded machine-specific paths in worktree edits via standards SSOT", async () => {
  const repo = initGitRepo({
    "README.md": "# demo\n",
  });
  try {
    const badPath = ["/", "Users", "/alice/repos/demo"].join("");
    writeFileSync(path.join(repo, "notes.txt"), `see ${badPath}\n`, "utf8");

    const findings = await runPreCommitContent({
      repoRoot: repo,
      files: ["notes.txt"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      findings.length >= 1,
      `expected finding for hardcoded path, got: ${JSON.stringify(findings)}`,
    );
    assert.equal(findings[0].checkId, "pre-commit-content");
    assert.equal(findings[0].severity, "error");

    const clean = await runPreCommitContent({
      repoRoot: repo,
      files: ["README.md"],
      baseRef: "main",
      env: process.env,
    });
    assert.deepEqual(clean, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("parseContentScanStderr extracts file, line, rule, and skips summary banners", () => {
  const samplePath = ["/", "home", "/example/project"].join("");
  const sample = [
    `src/cfg.sh:12: hardcoded path ${samplePath}`,
    "src/key.txt: secret pattern matched",
    "guardrails: remove the secrets or machine-specific paths above",
  ].join("\n");
  const parsed = parseContentScanStderr(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].file, "src/cfg.sh");
  assert.equal(parsed[0].line, 12);
  assert.equal(parsed[0].rule, "machine-specific-path");
  assert.equal(parsed[1].file, "src/key.txt");
  assert.equal(parsed[1].rule, "secret-pattern");
});

test("parseCommentLintStderr parses file:line messages and skips tool prefixes", () => {
  const sample = ["scripts/app.py:4: comment restates code", "code-tidying: 1 finding(s)"].join(
    "\n",
  );
  const parsed = parseCommentLintStderr(sample, "error");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].file, "scripts/app.py");
  assert.equal(parsed[0].line, 4);
  assert.equal(parsed[0].severity, "error");
});

test("comment-lint skips cleanly when disabled in automation.json", async () => {
  const repo = initGitRepo({
    "automation.json": JSON.stringify({ checks: { runChecks: { commentLint: false } } }),
    "app.py": "x = 1\n",
  });
  try {
    const findings = await runCommentLint({
      repoRoot: repo,
      files: ["app.py"],
      baseRef: "main",
      env: process.env,
    });
    assert.deepEqual(findings, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("lychee-offline detects broken local markdown links and parses JSON output", async () => {
  const parsed = parseLycheeJsonOutput(
    JSON.stringify({
      fail_map: {
        "/tmp/repo/docs/guide.md": [{ url: "./missing.md", status: { text: "Cannot find file" } }],
      },
    }),
    "/tmp/repo",
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].file, "docs/guide.md");
  assert.equal(parsed[0].rule, "broken-local-link");

  const repo = initGitRepo({
    "automation.json": JSON.stringify({ checks: { languages: ["markdown"] } }),
    "README.md": "# ok\n\nSee [missing](./does-not-exist.md).\n",
  });
  try {
    const findings = await runLycheeOffline({
      repoRoot: repo,
      files: ["README.md"],
      env: process.env,
    });
    assert.ok(findings.length >= 1);
    assert.equal(findings[0].checkId, "lychee-offline");
    assert.ok(
      findings[0].rule === "broken-local-link" || findings[0].rule === "tool-unavailable",
      `unexpected rule: ${findings[0].rule}`,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("lychee-offline reads a report larger than Node's default output limit", async () => {
  const repo = initGitRepo({
    "automation.json": "{}",
    "README.md": "# ok\n",
    "report.json": JSON.stringify({ error_map: {}, excluded_map: "x".repeat(2 * 1024 * 1024) }),
    "tools/lychee": "#!/bin/sh\ncat report.json\n",
  });
  try {
    chmodSync(path.join(repo, "tools/lychee"), 0o755);
    const env = { PATH: `${path.join(repo, "tools")}${path.delimiter}${process.env.PATH}` };
    assert.deepEqual(await runLycheeOffline({ repoRoot: repo, files: ["README.md"], env }), []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("ty parses concise output, respects automation.json toggles, and detects type errors", async () => {
  const parsed = parseTyConciseOutput(
    'src/demo.py:3:8: error[invalid-assignment] Object of type `Literal["oops"]` is not assignable to `int`\n',
    "/tmp/repo",
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].file, "src/demo.py");
  assert.equal(parsed[0].line, 3);
  assert.equal(parsed[0].rule, "invalid-assignment");
  assert.equal(parsed[0].severity, "error");

  const repo = initGitRepo({
    "automation.json": JSON.stringify({ checks: { languages: ["python"] } }),
    "bad.py": 'x: int = "not-an-int"\n',
  });
  try {
    const findings = await runTyCheck({
      repoRoot: repo,
      files: ["bad.py"],
      env: process.env,
    });
    assert.ok(findings.length >= 1);
    assert.equal(findings[0].checkId, "ty");
    assert.ok(
      findings[0].rule === "invalid-assignment" || findings[0].rule === "tool-unavailable",
      `unexpected rule: ${findings[0].rule}`,
    );

    const viaProvider = await runCheck({
      checkId: "exec-bit",
      repoRoot: repo,
      files: ["bad.py"],
    });
    assert.deepEqual(viaProvider, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("max-file-lines flags oversized changed files via standards SSOT engine", async () => {
  const oversized = `${Array.from({ length: 1050 }, (_, i) => `const x${i} = ${i};`).join("\n")}\n`;
  const repo = initGitRepo({
    "src/small.js": "export const ok = 1;\n",
  });
  try {
    writeFileSync(path.join(repo, "src/big.js"), oversized, "utf8");
    const findings = await runMaxFileLines({
      repoRoot: repo,
      files: ["src/big.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      findings.length >= 1,
      `expected max-file-lines finding, got ${JSON.stringify(findings)}`,
    );
    assert.equal(findings[0].checkId, "max-file-lines");
    assert.equal(findings[0].file, "src/big.js");
    assert.equal(findings[0].severity, "error");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("comment-hygiene detects disallowed markers via standards SSOT patterns", async () => {
  const parsed = parseCommentHygieneOutput("src/app.js\t4:warning-marker:FIXME\n");
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].file, "src/app.js");
  assert.equal(parsed[0].line, 4);
  assert.equal(parsed[0].rule, "warning-marker");

  const repo = initGitRepo({ "src/clean.js": "export const v = 1;\n" });
  try {
    const badComment = ["// ", "FIX", "ME: remove temporary hack\n"].join("");
    writeFileSync(path.join(repo, "src/bad.js"), `${badComment}export const x = 2;\n`, "utf8");
    const findings = await runCommentHygiene({
      repoRoot: repo,
      files: ["src/bad.js"],
      env: process.env,
    });
    assert.ok(findings.length >= 1);
    assert.equal(findings[0].checkId, "comment-hygiene");
    assert.equal(findings[0].file, "src/bad.js");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("automation-schema validates automation.json against schema and reports violations", async () => {
  const schemaDir = mkdtempSync(path.join(os.tmpdir(), "preflight-auto-schema-"));
  const repo = initGitRepo({ "automation.json": JSON.stringify({ schemaVersion: 1 }) });
  try {
    mkdirSync(path.join(schemaDir, "schemas/v1"), { recursive: true });
    writeFileSync(
      path.join(schemaDir, "schemas/v1/automation.schema.json"),
      JSON.stringify({
        type: "object",
        required: ["schemaVersion"],
        additionalProperties: false,
        properties: { schemaVersion: { const: 1 } },
      }),
      "utf8",
    );
    const clean = await runAutomationSchema({
      repoRoot: repo,
      files: ["automation.json"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: schemaDir },
    });
    assert.deepEqual(clean, []);

    writeFileSync(
      path.join(repo, "automation.json"),
      JSON.stringify({ schemaVersion: 1, bogusKey: true }),
      "utf8",
    );
    const bad = await runAutomationSchema({
      repoRoot: repo,
      files: ["automation.json"],
      env: { PREFLIGHT_CI_WORKFLOWS_DIR: schemaDir },
    });
    assert.ok(bad.length >= 1);
    assert.equal(bad[0].checkId, "automation-schema");
    assert.equal(bad[0].severity, "error");
  } finally {
    rmSync(schemaDir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("biome, ruff, and knip parsers produce normalized diagnostics", async () => {
  const biomeDiags = parseBiomeJsonOutput(
    JSON.stringify({
      diagnostics: [
        {
          category: "lint/suspicious/noDebugger",
          severity: "error",
          description: "Unexpected debugger statement.",
          location: {
            path: { file: "src/index.js" },
            sourceCode: "const a = 1;\ndebugger;\n",
            span: [13, 22],
          },
        },
      ],
    }),
    "/tmp/repo",
  );
  assert.equal(biomeDiags.length, 1);
  assert.equal(biomeDiags[0].file, "src/index.js");
  assert.equal(biomeDiags[0].line, 2);

  const ruffDiags = parseRuffJsonOutput(
    JSON.stringify([
      {
        code: "F401",
        filename: "/tmp/repo/app.py",
        location: { row: 1, column: 8 },
        message: "`os` imported but unused",
      },
    ]),
    "/tmp/repo",
  );
  assert.equal(ruffDiags.length, 1);
  assert.equal(ruffDiags[0].rule, "F401");
  assert.equal(ruffDiags[0].file, "app.py");

  const knipDiags = parseKnipJsonOutput(
    JSON.stringify({
      files: ["src/dead.ts"],
      issues: [{ file: "src/utils.ts", exports: [{ name: "unusedFn", line: 10 }] }],
    }),
  );
  assert.equal(knipDiags.length, 2);
  assert.equal(knipDiags[0].rule, "unused-file");
  assert.equal(knipDiags[1].rule, "unused-exports");

  const repo = initGitRepo({
    "automation.json": JSON.stringify({ checks: { languages: ["python", "javascript"] } }),
    "bad.py": "import os\n",
  });
  try {
    const ruffLive = await runRuffCheck({ repoRoot: repo, files: ["bad.py"], env: process.env });
    assert.ok(ruffLive.length >= 1);
    assert.ok(ruffLive[0].rule === "F401" || ruffLive[0].rule === "tool-unavailable");

    const biomeClean = await runBiomeCheck({ repoRoot: repo, files: ["bad.py"], env: process.env });
    assert.deepEqual(biomeClean, []);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("comment-lint preserves merge-base enforcement when branch lowers comment_lint to off", async () => {
  const repo = initGitRepo({
    "docs/conventions/comment-policy.yaml": "comment_lint: block\ncomment_posture: necessary\n",
    "app.js": "export const value = 1;\n",
  });
  try {
    execFileSync("git", ["checkout", "-q", "-b", "feat/lower-policy"], { cwd: repo, env: GIT_ENV });
    writeFileSync(
      path.join(repo, "docs/conventions/comment-policy.yaml"),
      "comment_lint: off\ncomment_posture: necessary\n",
      "utf8",
    );
    writeFileSync(
      path.join(repo, "app.js"),
      "// Set value to two\nexport const value = 2;\n",
      "utf8",
    );
    execFileSync("git", ["add", "."], { cwd: repo, env: GIT_ENV });
    execFileSync("git", ["commit", "-q", "-m", "chore: lower policy and add comment"], {
      cwd: repo,
      env: GIT_ENV,
    });

    const findings = await runCommentLint({
      repoRoot: repo,
      files: ["docs/conventions/comment-policy.yaml", "app.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      findings.some((f) => f.file === "app.js" && f.severity === "error"),
      `expected merge-base blocking comment-lint finding, got: ${JSON.stringify(findings)}`,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("biome layers repo config over standards baseline and respects auto mode for grandfathered errors", async () => {
  const repo = initGitRepo({
    "automation.json": JSON.stringify({
      checks: {
        languages: ["javascript"],
        staticAnalysis: { mode: "enforcing", tools: { biome: { mode: "auto" } } },
      },
    }),
    "biome.json": JSON.stringify({
      formatter: { lineWidth: 100 },
    }),
    "legacy.js": "export function run() {\n  console.log('grandfathered');\n  return 1;\n}\n",
  });
  try {
    writeFileSync(
      path.join(repo, "legacy.js"),
      "export function run() {\n  console.log('grandfathered');\n  return 2;\n}\n",
      "utf8",
    );
    const grandfathered = await runBiomeCheck({
      repoRoot: repo,
      files: ["legacy.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      grandfathered.every((f) => f.severity !== "error"),
      `expected grandfathered error in auto mode not to block, got: ${JSON.stringify(grandfathered)}`,
    );

    writeFileSync(
      path.join(repo, "fresh.js"),
      "export function fresh() {\n  console.log('new');\n}\n",
      "utf8",
    );
    const newFinding = await runBiomeCheck({
      repoRoot: repo,
      files: ["fresh.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      newFinding.some((f) => f.file === "fresh.js" && f.severity === "error"),
      `expected standards baseline rule (noConsole) to block on new file despite local biome.json, got: ${JSON.stringify(newFinding)}`,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("biome wraps standards baseline as root:true so nested root configs never trigger Biome errors", async () => {
  const repo = initGitRepo({
    "automation.json": JSON.stringify({
      checks: {
        languages: ["javascript"],
        staticAnalysis: { mode: "enforcing" },
      },
    }),
    "clean.js":
      'export function formatGreeting(recipientName, fallbackGreeting) {\n  return [fallbackGreeting, recipientName].join(", ");\n}\n',
    "subpkg/biome.json": JSON.stringify({ root: true }),
  });
  const fakeStandards = mkdtempSync(path.join(os.tmpdir(), "preflight-fake-standards-"));
  let tempConfigDir = "";
  try {
    mkdirSync(path.join(repo, ".git/info/lefthook-remotes/standards-main"), { recursive: true });
    writeFileSync(
      path.join(repo, ".git/info/lefthook-remotes/standards-main/biome.jsonc"),
      JSON.stringify({ root: true }),
      "utf8",
    );

    const cleanFindings = await runBiomeCheck({
      repoRoot: repo,
      files: ["clean.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.deepEqual(cleanFindings, []);

    writeFileSync(
      path.join(repo, "bad.js"),
      "export function bad() {\n  console.log('nope');\n}\n",
      "utf8",
    );
    const badFindings = await runBiomeCheck({
      repoRoot: repo,
      files: ["bad.js"],
      baseRef: "main",
      env: process.env,
    });
    assert.ok(
      badFindings.some(
        (f) =>
          f.file === "bad.js" && f.severity === "error" && f.rule === "lint/suspicious/noConsole",
      ),
      `expected accurate standards lint error on bad.js, got: ${JSON.stringify(badFindings)}`,
    );

    mkdirSync(path.join(fakeStandards, "components/biome"), { recursive: true });
    mkdirSync(path.join(fakeStandards, ".git/info/lefthook-remotes/standards-main"), {
      recursive: true,
    });
    const fakeStandardsBaseline = path.join(fakeStandards, "components/biome/biome.json");
    writeFileSync(
      fakeStandardsBaseline,
      JSON.stringify({
        root: false,
        formatter: { enabled: true, indentStyle: "space", indentWidth: 2, lineWidth: 100 },
        linter: { enabled: true, rules: { suspicious: { noConsole: "error" } } },
      }),
      "utf8",
    );
    const fakeStandardsComplexity = path.join(
      fakeStandards,
      "components/biome/biome-complexity.json",
    );
    writeFileSync(fakeStandardsComplexity, JSON.stringify({ root: false }), "utf8");
    writeFileSync(
      path.join(fakeStandards, "biome.jsonc"),
      JSON.stringify({ root: true, extends: ["./components/biome/biome.json"] }),
      "utf8",
    );
    writeFileSync(
      path.join(fakeStandards, ".git/info/lefthook-remotes/standards-main/biome.jsonc"),
      JSON.stringify({ root: true }),
      "utf8",
    );

    const built = buildLayeredBiomeConfig(repo, fakeStandardsBaseline);
    tempConfigDir = built.tempDir;
    assert.ok(built.tempDir.length > 0);
    const parsedConfig = JSON.parse(readFileSync(built.configPath, "utf8"));
    assert.equal(parsedConfig.root, true);
    assert.deepEqual(parsedConfig.extends, [fakeStandardsBaseline, fakeStandardsComplexity]);

    const biomeOut = execFileSync(
      "biome",
      [
        "check",
        "--reporter=json",
        "--no-errors-on-unmatched",
        `--config-path=${built.configPath}`,
        "clean.js",
      ],
      { cwd: repo, encoding: "utf8" },
    );
    assert.deepEqual(parseBiomeJsonOutput(biomeOut, repo), []);
  } finally {
    if (tempConfigDir) {
      rmSync(tempConfigDir, { recursive: true, force: true });
    }
    rmSync(fakeStandards, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});
