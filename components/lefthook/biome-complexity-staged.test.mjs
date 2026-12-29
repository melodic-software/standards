import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { commitFiles, GIT_ENV, git, useRepository } from "../policy-ratchets/test-repository.mjs";
import { main, sweepStaleConfigs } from "./lib/biome-complexity-staged.mjs";
import { lintFiles } from "./lib/biome-findings.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const COMPLEXITY_CFG = path.join(REPO_ROOT, "components/biome/biome-complexity.json");
const BASE_CFG = path.join(REPO_ROOT, "components/biome/biome.json");

const COMPLEX_FN = `export function complex(a: number, b: number, c: number, d: number, e: number, f: number): number {
  let out = 0;
  if (a > 0) {
    if (b > 0) {
      if (c > 0) {
        if (d > 0) {
          if (e > 0) {
            out += f;
          }
        }
      }
    }
  }
  return out;
}
`;

const checkComplexity = (file, extraEnv = {}) =>
  main([file], { ...process.env, BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG, ...extraEnv });

function makeTempRepo(t) {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    "biome.json": JSON.stringify({ root: true, extends: [BASE_CFG] }, null, 2),
  });
  return rootDir;
}

function enterTempRepo(t) {
  const previousFolder = process.cwd();
  t.after(() => process.chdir(previousFolder));
  const dir = makeTempRepo(t);
  process.chdir(dir);
  return dir;
}

test("diff-ratcheted biome complexity fails new violations, allows unchanged legacy counts, and fails increases", (t) => {
  const dir = enterTempRepo(t);
  fs.writeFileSync(path.join(dir, "clean.ts"), "export const ok = (x: number) => x + 1;\n");
  assert.equal(checkComplexity("clean.ts"), 0, "clean file passes");

  fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
  assert.equal(checkComplexity("bad.ts"), 1, "new file with complexity violation fails");

  git(dir, "add", "bad.ts");
  git(dir, "commit", "-q", "-m", "legacy baseline");

  fs.writeFileSync(
    path.join(dir, "bad.ts"),
    `${COMPLEX_FN}\nexport const helper = (n: number) => n * 2;\n`,
  );
  assert.equal(
    checkComplexity("bad.ts"),
    0,
    "touching legacy file without increasing violations passes",
  );

  fs.writeFileSync(
    path.join(dir, "bad.ts"),
    `${COMPLEX_FN}\nexport const second = (a: number, b: number, c: number, d: number, e: number, f: number) => a + b + c + d + e + f;\n`,
  );
  assert.equal(checkComplexity("bad.ts"), 1, "increasing findings in legacy file fails");
});

test("resolves relative BIOME_COMPLEXITY_CONFIG and relative BIOME_BIN against repo root across temp dirs", (t) => {
  const dir = enterTempRepo(t);
  fs.mkdirSync(path.join(dir, ".github/standards/biome"), { recursive: true });
  fs.copyFileSync(COMPLEXITY_CFG, path.join(dir, ".github/standards/biome/biome-complexity.json"));
  fs.mkdirSync(path.join(dir, "node_modules/.bin"), { recursive: true });
  const shimPath = path.join(dir, "node_modules/.bin/biome");
  const realBiome = execFileSync("which", ["biome"], { encoding: "utf8" }).trim();
  fs.writeFileSync(shimPath, `#!/bin/sh\nexec "${realBiome}" "$@"\n`, { mode: 0o755 });

  fs.writeFileSync(path.join(dir, "legacy.ts"), COMPLEX_FN);
  git(dir, "add", "legacy.ts");
  git(dir, "commit", "-q", "-m", "legacy");

  fs.writeFileSync(
    path.join(dir, "legacy.ts"),
    `${COMPLEX_FN}\nexport const ok = (n: number) => n + 1;\n`,
  );
  const relEnv = {
    ...process.env,
    BIOME_BIN: "node_modules/.bin/biome",
    BIOME_COMPLEXITY_CONFIG: ".github/standards/biome/biome-complexity.json",
  };
  assert.equal(
    main(["legacy.ts"], relEnv),
    0,
    "relative BIOME_BIN and BIOME_COMPLEXITY_CONFIG resolve cleanly when comparing against HEAD in tmpdir",
  );
});

test("ignores nested root biome.jsonc in .git/info/lefthook-remotes and .work and supports biome.jsonc", (t) => {
  const dir = enterTempRepo(t);
  fs.rmSync(path.join(dir, "biome.json"));
  fs.writeFileSync(
    path.join(dir, "biome.jsonc"),
    `{
  // JSONC comment + trailing comma
  "root": true,
  "extends": [${JSON.stringify(BASE_CFG)}],
  "files": {
    "includes": ["**", "!**/ignored.ts",],
  },
}
`,
    "utf8",
  );
  fs.mkdirSync(path.join(dir, ".git/info/lefthook-remotes/standards-main"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".git/info/lefthook-remotes/standards-main/biome.jsonc"),
    JSON.stringify({ root: true }),
    "utf8",
  );
  fs.mkdirSync(path.join(dir, ".work/nested"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".work/nested/biome.jsonc"),
    JSON.stringify({ root: true }),
    "utf8",
  );
  git(dir, "add", "-A", "biome.jsonc");
  git(dir, "commit", "-q", "-m", "switch to biome.jsonc");

  fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
  fs.writeFileSync(path.join(dir, "ignored.ts"), COMPLEX_FN);
  assert.equal(checkComplexity("ignored.ts"), 0, "repo files.includes exclusion is preserved");
  assert.equal(checkComplexity("bad.ts"), 1, "complexity violation detected despite nested roots");

  const rootLeftovers = fs.readdirSync(dir).filter((name) => name.startsWith(".lh-biome-cfg-"));
  const gitLeftovers = fs
    .readdirSync(path.join(dir, ".git"))
    .filter((name) => name.startsWith(".lh-biome-cfg-"));
  assert.deepEqual(rootLeftovers, [], "standard clone writes nothing into rootDir");
  assert.deepEqual(gitLeftovers, [], "temp config inside .git is cleaned up");
});

test("linked worktree fallback cleans up temp config and sweeps stale dead-PID or old files", (t) => {
  const dir = enterTempRepo(t);
  const wtDir = `${dir}-wt`;
  git(dir, "worktree", "add", "-q", "-b", "wt-branch", wtDir);
  assert.equal(fs.lstatSync(path.join(wtDir, ".git")).isFile(), true, "worktree .git is a file");

  fs.mkdirSync(path.join(wtDir, ".work/nested"), { recursive: true });
  fs.writeFileSync(
    path.join(wtDir, ".work/nested/biome.jsonc"),
    JSON.stringify({ root: true }),
    "utf8",
  );

  const deadPidFile = path.join(wtDir, ".lh-biome-cfg-999999-abcdef012345.json");
  const oldFile = path.join(wtDir, `.lh-biome-cfg-${process.pid}-111111111111.json`);
  const freshLiveFile = path.join(wtDir, `.lh-biome-cfg-${process.pid}-222222222222.json`);
  fs.writeFileSync(deadPidFile, "{}");
  fs.writeFileSync(oldFile, "{}");
  fs.writeFileSync(freshLiveFile, "{}");
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(oldFile, tenMinutesAgo, tenMinutesAgo);

  process.chdir(wtDir);
  fs.writeFileSync(path.join(wtDir, "bad.ts"), COMPLEX_FN);
  assert.equal(checkComplexity("bad.ts"), 1, "linked worktree detects complexity violation");

  assert.equal(fs.existsSync(deadPidFile), false, "dead-PID stale temp file was swept");
  assert.equal(fs.existsSync(oldFile), false, "mtime>5m stale temp file was swept");
  assert.equal(fs.existsSync(freshLiveFile), true, "fresh live-PID temp file was preserved");
  fs.rmSync(freshLiveFile, { force: true });

  const leftovers = fs.readdirSync(wtDir).filter((name) => name.startsWith(".lh-biome-cfg-"));
  assert.deepEqual(leftovers, [], "worktree temp config cleaned up after run");
  assert.equal(typeof sweepStaleConfigs, "function");
});

test("HOOK_BIOME_COMPLEXITY_DISABLED=true opts out cleanly and legacy HOOK_BIOME_COMPLEXITY_ENABLED=false remains compatible", (t) => {
  const dir = enterTempRepo(t);
  fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
  assert.equal(
    checkComplexity("bad.ts", { HOOK_BIOME_COMPLEXITY_DISABLED: "true" }),
    0,
    "canonical HOOK_BIOME_COMPLEXITY_DISABLED=true skips complexity check",
  );
  assert.equal(
    checkComplexity("bad.ts", { HOOK_BIOME_COMPLEXITY_ENABLED: "false" }),
    0,
    "legacy HOOK_BIOME_COMPLEXITY_ENABLED=false remains backward-compatible",
  );
});

function runLintHook(dir, file) {
  const remote = path.join(dir, ".git/info/lefthook-remotes/standards-main");
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  fs.symlinkSync(REPO_ROOT, remote);
  return spawnSync("sh", [path.join(remote, ".lefthook/pre-commit/standards-lint-js.sh"), file], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
  });
}

function writeOlderSyncedCopy(dir) {
  const syncedDir = path.join(dir, ".github/standards/biome");
  fs.mkdirSync(syncedDir, { recursive: true });
  const complexity = { noExcessiveCognitiveComplexity: "off", useMaxParams: "off" };
  fs.writeFileSync(
    path.join(syncedDir, "biome-complexity.json"),
    JSON.stringify({ root: false, linter: { rules: { complexity } } }),
  );
}

function testLiveLimitsWin(mode, loser, writeLoser) {
  test(`${mode} mode: the live complexity limits win over ${loser}`, (t) => {
    const dir = makeTempRepo(t);
    writeLoser(dir);
    fs.writeFileSync(
      path.join(dir, "automation.json"),
      JSON.stringify({ checks: { staticAnalysis: { mode } } }),
    );
    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    git(dir, "add", "-A");
    const { status, stdout, stderr } = runLintHook(dir, "bad.ts");
    const output = stdout + stderr;
    assert.equal(status, 1, output);
    assert.match(output, /useMaxParams/u);
  });
}

for (const mode of ["enforcing", "auto"]) {
  testLiveLimitsWin(mode, "an older synced copy", writeOlderSyncedCopy);
  testLiveLimitsWin(mode, "a Biome file that names it and turns the limits off", (dir) => {
    writeOlderSyncedCopy(dir);
    fs.writeFileSync(
      path.join(dir, "biome.json"),
      JSON.stringify({
        root: true,
        extends: ["./.github/standards/biome/biome-complexity.json"],
        linter: { rules: { complexity: { useMaxParams: "off" } } },
      }),
    );
  });
}

test("the live complexity limits apply when no configuration is named", (t) => {
  const dir = enterTempRepo(t);
  writeOlderSyncedCopy(dir);
  fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
  const { BIOME_COMPLEXITY_CONFIG: _unset, ...env } = process.env;
  assert.equal(main(["bad.ts"], env), 1);
});

function lintOwnBiomeConfig(t, sharedIncludes, ownIncludes) {
  const dir = makeTempRepo(t);
  const writeConfig = (name, config) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(config));
  writeConfig("automation.json", { checks: {} });
  writeConfig("shared.json", { root: false, files: { includes: sharedIncludes } });
  writeConfig("biome.json", {
    root: true,
    extends: ["./shared.json"],
    files: { includes: ownIncludes },
  });
  git(dir, "add", "-A");
  const { status, stderr } = runLintHook(dir, "biome.json");
  return { status, reportsRule: stderr.includes("noBiomeFirstException") };
}

test("a catch-all scope that no extended file repeats is not reported", (t) => {
  assert.deepEqual(lintOwnBiomeConfig(t, ["src/**"], ["**", "!dist"]), {
    status: 0,
    reportsRule: false,
  });
});

test("a catch-all scope that an extended file repeats is reported", (t) => {
  assert.deepEqual(lintOwnBiomeConfig(t, ["**"], ["**", "!dist"]), {
    status: 1,
    reportsRule: true,
  });
});

test("a renamed file in a subfolder is compared with its old path", (t) => {
  const dir = enterTempRepo(t);
  fs.mkdirSync("src");
  fs.writeFileSync("src/old name.ts", COMPLEX_FN);
  git(dir, "add", "src");
  git(dir, "commit", "-q", "-m", "legacy");
  git(dir, "mv", "src/old name.ts", "src/new name.ts");
  assert.equal(checkComplexity("src/new name.ts"), 0, "the old findings do not count as new");

  fs.appendFileSync("src/new name.ts", COMPLEX_FN.replace("complex", "second"));
  git(dir, "add", "src");
  assert.equal(checkComplexity("src/new name.ts"), 1, "a finding added with the rename is new");
});

test("in a repository without a commit every complexity finding is new", (t) => {
  const dir = enterTempRepo(t);
  git(dir, "update-ref", "-d", "HEAD");
  fs.writeFileSync("first.ts", COMPLEX_FN);
  git(dir, "add", "first.ts");
  assert.equal(checkComplexity("first.ts"), 1);
});

test("the temp config is private and never replaces an existing file", (t) => {
  const dir = enterTempRepo(t);
  const taken = Buffer.alloc(6, 1);
  const free = Buffer.alloc(6, 2);
  const configPath = (bytes) =>
    path.join(dir, ".git", `.lh-biome-cfg-${String(process.pid)}-${bytes.toString("hex")}.json`);
  fs.writeFileSync(configPath(taken), "kept");
  const answers = [taken, free];
  t.mock.method(crypto, "randomBytes", () => answers.shift());
  fs.writeFileSync("clean.ts", "export const ok = 1;\n");
  const shim = path.join(dir, "biome-shim");
  fs.writeFileSync(shim, `#!/bin/sh\nls -l "${configPath(free)}" >"${dir}/mode"\n`, {
    mode: 0o755,
  });

  assert.equal(main(["clean.ts"], { ...process.env, BIOME_BIN: shim }), 0);
  assert.match(fs.readFileSync("mode", "utf8"), /^-rw-------/u);
  assert.equal(fs.readFileSync(configPath(taken), "utf8"), "kept");
  assert.equal(fs.existsSync(configPath(free)), false);
});

function runCheckWithBiome(t, biomeLine) {
  const dir = enterTempRepo(t);
  fs.writeFileSync("clean.ts", "export const ok = 1;\n");
  const shim = path.join(dir, "biome-shim");
  fs.writeFileSync(shim, `#!/bin/sh\n${biomeLine}\n`, { mode: 0o755 });
  const script = path.join(HERE, "lib/biome-complexity-staged.mjs");
  const { status, stderr } = spawnSync(process.execPath, [script, "clean.ts"], {
    env: { ...process.env, BIOME_BIN: shim },
    encoding: "utf8",
  });
  const tempConfigs = fs.readdirSync(".git").filter((name) => name.startsWith(".lh-biome-cfg-"));
  return { status, stderr, tempConfigs };
}

test("a signal that arrives while Biome runs ends the check once the temp config is gone", (t) => {
  const stopped = { status: 143, stderr: "", tempConfigs: [] };
  assert.deepEqual(runCheckWithBiome(t, "kill -TERM $PPID"), stopped);
});

test("a signal that also ends Biome is not reported as a Biome error", (t) => {
  const stopped = { status: 143, stderr: "", tempConfigs: [] };
  assert.deepEqual(runCheckWithBiome(t, "kill -TERM $PPID $$"), stopped);
});

test("a signal that reaches the check after it ended Biome still ends the check without an error", (t) => {
  const stopped = { status: 143, stderr: "", tempConfigs: [] };
  const signalCheckLate = "(while kill -0 $$; do :; done; kill -TERM $PPID) >/dev/null 2>&1 &";
  assert.deepEqual(runCheckWithBiome(t, `${signalCheckLate}\nkill -TERM $$`), stopped);
});

test("Biome that fails without a signal to the check ends it with its error", (t) => {
  const { status, stderr, tempConfigs } = runCheckWithBiome(t, "kill -TERM $$");
  assert.equal(status, 1);
  assert.match(stderr, /Error: biome exited null/u);
  assert.deepEqual(tempConfigs, []);
});

test("Biome that fails does not count as a clean lint", (t) => {
  const dir = enterTempRepo(t);
  const shim = path.join(dir, "biome-shim");
  fs.writeFileSync(shim, "#!/bin/sh\necho 'broken rule' >&2\nexit 2\n", { mode: 0o755 });
  assert.throws(
    () => lintFiles({ rootDir: dir, configPath: "biome.json", files: ["a.ts"], biomeCmd: shim }),
    { message: "biome exited 2: broken rule" },
  );
});
