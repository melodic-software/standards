import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { writeFiles } from "../policy-ratchets/test-repository.mjs";
import { runKnip, runStaticAnalysis } from "./static-analysis.mjs";

const RESOLVER = ".github/actions/resolve-run-checks-options/resolve.ts";
const ENGINE = ".github/actions/check-static-analysis/run.mjs";
const OPTIONS = '{"tools":"knip","knip-mode":"enforcing"}';
const RESOLVES = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.GITHUB_OUTPUT, 'repo-code-static-analysis-options-json=${OPTIONS}\\n');
`;

function temporaryFolder(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-static-analysis-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFiles(dir, files);
  return dir;
}

const engineThat = ({
  prints = [],
  outcomes = [],
  exits = 0,
  runsWith = "",
  shows = [],
  base = "main",
}) => `import { appendFileSync } from "node:fs";
if (process.env.OPTIONS_JSON !== '${OPTIONS}') throw new Error("not the resolved options");
if (process.env.BASE_REF !== ${JSON.stringify(base)}) throw new Error("not the base branch");
if (process.argv.slice(2).join(" ") !== ${JSON.stringify(runsWith)}) throw new Error("not the tools");
for (const line of ${JSON.stringify(prints)}) console.log(line);
for (const name of ${JSON.stringify(shows)}) console.log("[warning] " + process.env[name]);
appendFileSync(process.env.GITHUB_OUTPUT, ${JSON.stringify(outcomes.map((line) => `${line}\n`).join(""))});
process.exit(${exits});
`;

function check(
  t,
  {
    run = runStaticAnalysis,
    resolver = RESOLVES,
    repoRoot = temporaryFolder(t, { "src/a b.ts": "" }),
    baseRef = "origin/main",
    ...engine
  },
) {
  const ciWorkflows = temporaryFolder(t, { [RESOLVER]: resolver, [ENGINE]: engineThat(engine) });
  const env = { ...process.env, PREFLIGHT_CI_WORKFLOWS_DIR: ciWorkflows };
  return run({ repoRoot, files: ["src/a b.ts"], baseRef, env });
}

test("a change that the engine accepts has no diagnostics", async (t) => {
  assert.deepEqual(await check(t, { outcomes: ["knip-outcome=success"] }), []);
});

test("the engine's findings keep their level, file, line and text", async (t) => {
  const diagnostics = await check(t, {
    prints: [
      "knip: using 6 from PATH",
      "[error] src/a b.ts:3: [exports] a",
      "[warning] src/a b.ts: [files] b",
    ],
    outcomes: ["knip-outcome=failure"],
    exits: 1,
  });
  assert.deepEqual(diagnostics, [
    {
      checkId: "static-analysis",
      severity: "error",
      file: "src/a b.ts",
      line: 3,
      message: "[exports] a",
    },
    { checkId: "static-analysis", severity: "warning", file: "src/a b.ts", message: "[files] b" },
  ]);
});

function repository(t, files) {
  const repoRoot = temporaryFolder(t, { "src/a b.ts": "", ...files });
  execFileSync("git", ["init", "--quiet"], { cwd: repoRoot });
  return repoRoot;
}

test("knip runs alone and reports under its own name", async (t) => {
  const diagnostics = await check(t, {
    repoRoot: repository(t, { "app/package.json": "{}" }),
    run: runKnip,
    runsWith: "--tools knip",
    prints: ["[error] src/a b.ts:3: [exports] a"],
    outcomes: ["knip-outcome=failure"],
    exits: 1,
  });
  assert.deepEqual(
    diagnostics.map(({ checkId, message }) => [checkId, message]),
    [["knip", "[exports] a"]],
  );
});

test("knip does not run where no package exists or where it is switched off", async (t) => {
  const off = JSON.stringify({ checks: { runChecks: { knip: false } } });
  for (const [files, findings] of [
    [{}, 0],
    [{ "package.json": "{}", "automation.json": off }, 0],
    [{ "package.json": "{}" }, 1],
  ]) {
    const found = await check(t, {
      repoRoot: repository(t, files),
      run: runKnip,
      runsWith: "--tools knip",
      prints: ["[error] unused"],
      outcomes: ["knip-outcome=failure"],
      exits: 1,
    });
    assert.equal(found.length, findings, Object.keys(files).join());
  }
});

test("another base branch does not become the default branch", async (t) => {
  const repoRoot = repository(t, {});
  const author = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  const commit = ["commit", "--quiet", "--allow-empty", "--no-verify", "--message", "first"];
  execFileSync("git", ["checkout", "--quiet", "-b", "main"], { cwd: repoRoot });
  execFileSync("git", [...author, "-c", "commit.gpgsign=false", ...commit], { cwd: repoRoot });
  const found = await check(t, {
    repoRoot,
    baseRef: "origin/feat/parent",
    base: "feat/parent",
    shows: ["BASE_REF", "STATIC_ANALYSIS_DEFAULT_BRANCH"],
    outcomes: ["knip-outcome=success"],
  });
  assert.deepEqual(
    found.map(({ message }) => message),
    ["feat/parent", "main"],
  );
});

test("the engine keeps its results in the Git folder of the worktree that it checks", async (t) => {
  const repoRoot = realpathSync(temporaryFolder(t, { "repo/a.ts": "" }));
  const git = (...args) => execFileSync("git", args, { cwd: path.join(repoRoot, "repo") });
  git("init", "--quiet");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-mt");
  git("worktree", "add", "--quiet", "../other");
  const shown = async (folder) => {
    const [{ message }] = await check(t, {
      repoRoot: path.join(repoRoot, folder),
      shows: ["AUTOMATION_SA_RESULTS_CACHE_DIR"],
      outcomes: ["knip-outcome=success"],
    });
    return path.relative(repoRoot, message);
  };
  assert.equal(await shown("repo"), "repo/.git/static-analysis-cache");
  assert.equal(await shown("other"), "repo/.git/worktrees/other/static-analysis-cache");
});

test("the name of a tool is not taken for a file", async (t) => {
  const [finding] = await check(t, {
    prints: ["[error] golangci: golangci exited unexpectedly"],
    outcomes: ["golangci-outcome=failure"],
    exits: 1,
  });
  assert.equal(finding.file, undefined);
  assert.equal(finding.message, "golangci: golangci exited unexpectedly");
});

test("a tool that did not judge the change blocks, also when the engine exits with 0", async (t) => {
  const [finding, ...others] = await check(t, {
    prints: ["golangci: parallel golangci-lint is running"],
    outcomes: ["golangci-outcome=not-judged"],
  });
  assert.deepEqual(others, []);
  assert.equal(finding.severity, "error");
  assert.match(finding.message, /golangci did not judge this change \(not-judged\).*parallel/u);
});

test("the reason for an unjudged tool comes from its own lines, else from the end of the output", async (t) => {
  const reasonFor = async (prints) => {
    const [finding] = await check(t, { prints, outcomes: ["ty-outcome=not-judged"] });
    return finding.message;
  };
  const own = await reasonFor(["ty: uv is missing", "typos: using 1 from PATH"]);
  assert.match(own, /uv is missing$/u);
  assert.match(await reasonFor(["uv is missing"]), /uv is missing$/u);
});

test("an engine that passes without naming a tool blocks", async (t) => {
  const [finding, ...others] = await check(t, {});
  assert.deepEqual(others, []);
  assert.equal(finding.severity, "error");
  assert.match(finding.message, /named no tool/u);
});

test("an engine that fails without a finding blocks and shows its output", async (t) => {
  const [finding, ...others] = await check(t, { prints: ["it broke"], exits: 2 });
  assert.deepEqual(others, []);
  assert.equal(finding.rule, "engine-error");
  assert.match(finding.message, /exited 2: it broke/u);
});

test("settings that cannot be resolved stop the check", async (t) => {
  await assert.rejects(
    check(t, { resolver: 'console.error("bad automation.json"); process.exit(1);' }),
    /resolve-run-checks-options failed: bad automation\.json/u,
  );
});
