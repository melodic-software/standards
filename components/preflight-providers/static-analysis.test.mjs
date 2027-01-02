import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  commitFiles,
  git,
  useRepository,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
import { findInCiWorkflows } from "./ci-workflows-checkout.mjs";
import { main } from "./provider.mjs";
import { runBiome, runGltf, runKnip, runStaticAnalysis } from "./static-analysis.mjs";

const RESOLVER = ".github/actions/resolve-run-checks-options/resolve.ts";
const ENGINE = ".github/actions/check-static-analysis/run.mjs";
const OPTIONS = '{"tools":"knip","knip-mode":"enforcing"}';
const STANDARDS_DIR = path.resolve(import.meta.dirname, "../..");
const REAL_ENGINE = findInCiWorkflows(ENGINE, process.env, STANDARDS_DIR);
const RESOLVES = `import { appendFileSync } from "node:fs";
if (process.env.STANDARDS_DIR !== ${JSON.stringify(STANDARDS_DIR)}) throw new Error("not the standards checkout");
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
  printsNewFiles = false,
  base = "main",
}) => `import { appendFileSync, readFileSync } from "node:fs";
if (process.env.OPTIONS_JSON !== '${OPTIONS}') throw new Error("not the resolved options");
if (process.env.BASE_REF !== ${JSON.stringify(base)}) throw new Error("not the base branch");
if (process.argv.slice(2).join(" ") !== ${JSON.stringify(runsWith)}) throw new Error("not the tools");
for (const line of ${JSON.stringify(prints)}) console.log(line);
for (const name of ${JSON.stringify(shows)}) console.log("[warning] " + process.env[name]);
if (${printsNewFiles}) {
  const list = readFileSync(process.env.AUTOMATION_SA_NEW_FILES_LIST, "utf8");
  for (const file of list.split("\\0").filter(Boolean)) console.log("[warning] " + file + ": new");
}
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
    callerBase = "",
    files = ["src/a b.ts"],
    ...engine
  },
) {
  const ciWorkflows = temporaryFolder(t, { [RESOLVER]: resolver, [ENGINE]: engineThat(engine) });
  const env = {
    ...process.env,
    GH_PREFLIGHT_BASE_REF: callerBase,
    PREFLIGHT_CI_WORKFLOWS_DIR: ciWorkflows,
  };
  return run({ repoRoot, files, baseRef, env });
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
  git(repoRoot, "init", "--quiet");
  return repoRoot;
}

test("each check of changed files fails in a repository without a base", async (t) => {
  for (const run of [runStaticAnalysis, runBiome, runKnip, runGltf]) {
    const repoRoot = repository(t, { "package.json": "{}", "biome.json": "{}" });
    git(repoRoot, "checkout", "-q", "-b", "topic");
    commitFiles(repoRoot, {});
    const [problem] = await check(t, { run, repoRoot, baseRef: "", callerBase: "HEAD" });
    assert.equal(problem?.rule, "no-merge-base");
  }
});

test("the engine gets a base only in a run over changed files", async (t) => {
  for (const [callerBase, base] of [
    ["", ""],
    ["origin/main", "main"],
  ]) {
    const { rootDir: repoRoot } = useRepository(t);
    commitFiles(repoRoot, { "src/a b.ts": "", "package.json": "{}", "biome.json": "{}" });
    for (const [run, runsWith] of [
      [runStaticAnalysis, ""],
      [runBiome, "--tools biome"],
      [runKnip, "--tools knip"],
      [runGltf, "--tools gltf"],
    ]) {
      const outcomes = ["knip-outcome=success"];
      const options = { run, runsWith, repoRoot, baseRef: "", callerBase, base, outcomes };
      assert.deepEqual(await check(t, options), []);
    }
  }
});

test("a Biome error on the base branch fails a full run, not a run over changed files", {
  skip: REAL_ENGINE ? false : "needs a ci-workflows checkout",
}, async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  const settings = { "biome.json": "{}\n", "automation.json": '{ "schemaVersion": 1 }\n' };
  commitFiles(repoRoot, { ...settings, "old.js": "export const isSame = (a) => a == 1;\n" });
  git(repoRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repoRoot, "checkout", "--quiet", "-b", "topic");
  commitFiles(repoRoot, { "new.js": "export const value = 1;\n" });
  const findingsOf = async (files, GH_PREFLIGHT_BASE_REF) => {
    const PREFLIGHT_CI_WORKFLOWS_DIR = REAL_ENGINE.slice(0, -ENGINE.length);
    const env = { ...process.env, GH_PREFLIGHT_BASE_REF, PREFLIGHT_CI_WORKFLOWS_DIR };
    const found = await runBiome({ repoRoot, files, baseRef: "", env });
    return found.map(({ severity, file, line }) => [severity, file, line]);
  };
  assert.deepEqual(await findingsOf(["new.js"], "origin/main"), []);
  const everyFile = ["automation.json", "biome.json", "new.js", "old.js"];
  assert.deepEqual(await findingsOf(everyFile, ""), [["error", "old.js", 1]]);
});

test("an advisory becomes a warning with its file and line, and does not fail the check", async (t) => {
  const hidden = "ast-grep: 3 more advisory finding(s) not shown";
  const repoRoot = temporaryFolder(t, { "src/a b.ts": "" });
  const ciWorkflows = temporaryFolder(t, {
    [RESOLVER]: RESOLVES,
    [ENGINE]: engineThat({
      prints: ["[advisory] src/a b.ts:3: [silent-catch] a", hidden],
      outcomes: ["ast-grep-outcome=success"],
      base: "",
    }),
  });
  const printed = [];
  const status = await main(
    ["check", "--repo", repoRoot, "--check", "static-analysis", "--file", "src/a b.ts"],
    {
      stdout: { write: (text) => printed.push(text) },
      env: { ...process.env, GH_PREFLIGHT_BASE_REF: "", PREFLIGHT_CI_WORKFLOWS_DIR: ciWorkflows },
    },
  );
  const warning = { checkId: "static-analysis", severity: "warning" };
  assert.deepEqual(JSON.parse(printed.join("")).diagnostics, [
    { ...warning, file: "src/a b.ts", line: 3, message: "[silent-catch] a" },
    { ...warning, message: hidden },
  ]);
  assert.equal(status, 0);
});

test("no finding is lost when the engine exits right after it prints", async (t) => {
  const prints = ["a", "b"].map((name) => `[error] ${name.repeat(2 ** 20)}`);
  const found = await check(t, { prints, outcomes: ["knip-outcome=failure"], exits: 1 });
  assert.deepEqual(
    found.map(({ message }) => message.length),
    [2 ** 20, 2 ** 20],
  );
});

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

test("gltf runs alone, unless it is switched off", async (t) => {
  const off = JSON.stringify({ checks: { runChecks: { gltf: false } } });
  for (const [files, checkIds] of [
    [{}, ["gltf"]],
    [{ "automation.json": off }, []],
  ]) {
    const found = await check(t, {
      repoRoot: repository(t, files),
      run: runGltf,
      runsWith: "--tools gltf",
      prints: ["[error] lamp.glb: [INVALID_JSON] broken"],
      outcomes: ["gltf-outcome=failure"],
      exits: 1,
    });
    assert.deepEqual(
      found.map(({ checkId }) => checkId),
      checkIds,
    );
  }
});

test("biome runs alone, unless it is switched off or nothing says that the repository uses it", async (t) => {
  const off = JSON.stringify({ checks: { runChecks: { biome: false } } });
  for (const [files, checkIds] of [
    [{}, []],
    [{ "biome.json": "{}", "automation.json": off }, []],
    [{ "automation.json": "{}" }, ["biome"]],
    [{ "biome.jsonc": "{}" }, ["biome"]],
  ]) {
    const found = await check(t, {
      repoRoot: repository(t, files),
      run: runBiome,
      runsWith: "--tools biome",
      prints: ["[error] src/a b.ts:3: [lint/style/noNonNullAssertion] a"],
      outcomes: ["biome-outcome=failure"],
      exits: 1,
    });
    assert.deepEqual(
      found.map(({ checkId }) => checkId),
      checkIds,
      Object.keys(files).join(),
    );
  }
});

test("another base branch does not become the default branch", async (t) => {
  const { rootDir: repoRoot } = useRepository(t);
  commitFiles(repoRoot, { "src/a b.ts": "" });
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

test("the engine keeps its results per worktree and shares the installed packages", async (t) => {
  const { parent, rootDir } = useRepository(t);
  commitFiles(rootDir, { "a.ts": "" });
  git(rootDir, "worktree", "add", "--quiet", "../other");
  const shown = async (folder) => {
    const found = await check(t, {
      repoRoot: path.join(parent, folder),
      shows: ["AUTOMATION_SA_RESULTS_CACHE_DIR", "AUTOMATION_SA_PACKAGES_CACHE_DIR"],
      outcomes: ["knip-outcome=success"],
    });
    return found.map(({ message }) => path.relative(realpathSync(parent), message));
  };
  const packages = "upstream/.git/static-analysis-packages";
  assert.deepEqual(await shown("upstream"), ["upstream/.git/static-analysis-cache", packages]);
  assert.deepEqual(await shown("other"), [
    "upstream/.git/worktrees/other/static-analysis-cache",
    packages,
  ]);
});

test("the engine learns which of the requested files Git does not track yet", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { ".gitignore": "ignored.ts\n", "a.ts": "" });
  writeFiles(rootDir, { "a.ts": "1", "b c.ts": "", "ignored.ts": "", "unrequested.ts": "" });
  const found = await check(t, {
    repoRoot: rootDir,
    files: ["a.ts", "b c.ts", "ignored.ts"],
    printsNewFiles: true,
    outcomes: ["knip-outcome=success"],
  });
  assert.deepEqual(
    found.map(({ file }) => file),
    ["b c.ts"],
  );
});

test("a list of new files that Git cannot give stops the check", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { "a.ts": "" });
  writeFiles(rootDir, { ".git/index": "broken" });
  await assert.rejects(
    check(t, { repoRoot: rootDir, outcomes: ["knip-outcome=success"] }),
    /git ls-files failed: .+/u,
  );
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
