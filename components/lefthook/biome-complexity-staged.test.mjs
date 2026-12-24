import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { main, sweepStaleConfigs } from "./lib/biome-complexity-staged.mjs";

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

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "standards-biome-ratchet-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
  fs.writeFileSync(
    path.join(dir, "biome.json"),
    JSON.stringify({ root: true, extends: [BASE_CFG] }, null, 2),
    "utf8",
  );
  execFileSync("git", ["add", "biome.json"], { cwd: dir, env });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, env });
  return { dir, env };
}

test("diff-ratcheted biome complexity fails new violations, allows unchanged legacy counts, and fails increases", () => {
  const { dir, env } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    const runEnv = { ...process.env, BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG };

    fs.writeFileSync(path.join(dir, "clean.ts"), "export const ok = (x: number) => x + 1;\n");
    assert.equal(main(["clean.ts"], runEnv), 0, "clean file passes");

    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    assert.equal(main(["bad.ts"], runEnv), 1, "new file with complexity violation fails");

    execFileSync("git", ["add", "bad.ts"], { cwd: dir, env });
    execFileSync("git", ["commit", "-q", "-m", "legacy baseline"], { cwd: dir, env });

    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `${COMPLEX_FN}\nexport const helper = (n: number) => n * 2;\n`,
    );
    assert.equal(
      main(["bad.ts"], runEnv),
      0,
      "touching legacy file without increasing violations passes",
    );

    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `${COMPLEX_FN}\nexport const second = (a: number, b: number, c: number, d: number, e: number, f: number) => a + b + c + d + e + f;\n`,
    );
    assert.equal(main(["bad.ts"], runEnv), 1, "increasing findings in legacy file fails");
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolves relative BIOME_COMPLEXITY_CONFIG and relative BIOME_BIN against repo root across temp dirs", () => {
  const { dir, env } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    fs.mkdirSync(path.join(dir, ".github/standards/biome"), { recursive: true });
    fs.copyFileSync(
      COMPLEXITY_CFG,
      path.join(dir, ".github/standards/biome/biome-complexity.json"),
    );
    fs.mkdirSync(path.join(dir, "node_modules/.bin"), { recursive: true });
    const shimPath = path.join(dir, "node_modules/.bin/biome");
    const realBiome = execFileSync("which", ["biome"], { encoding: "utf8" }).trim();
    fs.writeFileSync(shimPath, `#!/bin/sh\nexec "${realBiome}" "$@"\n`, { mode: 0o755 });

    fs.writeFileSync(path.join(dir, "legacy.ts"), COMPLEX_FN);
    execFileSync("git", ["add", "legacy.ts"], { cwd: dir, env });
    execFileSync("git", ["commit", "-q", "-m", "legacy"], { cwd: dir, env });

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
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ignores nested root biome.jsonc in .git/info/lefthook-remotes and .work and supports biome.jsonc", () => {
  const { dir, env } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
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
    execFileSync("git", ["add", "-A", "biome.jsonc"], { cwd: dir, env });
    execFileSync("git", ["commit", "-q", "-m", "switch to biome.jsonc"], { cwd: dir, env });

    const runEnv = { ...process.env, BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG };
    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    fs.writeFileSync(path.join(dir, "ignored.ts"), COMPLEX_FN);
    assert.equal(main(["ignored.ts"], runEnv), 0, "repo files.includes exclusion is preserved");
    assert.equal(main(["bad.ts"], runEnv), 1, "complexity violation detected despite nested roots");

    const rootLeftovers = fs.readdirSync(dir).filter((name) => name.startsWith(".lh-biome-cfg-"));
    const gitLeftovers = fs
      .readdirSync(path.join(dir, ".git"))
      .filter((name) => name.startsWith(".lh-biome-cfg-"));
    assert.deepEqual(rootLeftovers, [], "standard clone writes nothing into rootDir");
    assert.deepEqual(gitLeftovers, [], "temp config inside .git is cleaned up");
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("linked worktree fallback cleans up temp config and sweeps stale dead-PID or old files", () => {
  const { dir, env } = makeTempRepo();
  const wtDir = `${dir}-wt`;
  const prevCwd = process.cwd();
  try {
    execFileSync("git", ["worktree", "add", "-q", "-b", "wt-branch", wtDir], { cwd: dir, env });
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
    const runEnv = { ...process.env, BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG };
    fs.writeFileSync(path.join(wtDir, "bad.ts"), COMPLEX_FN);
    assert.equal(main(["bad.ts"], runEnv), 1, "linked worktree detects complexity violation");

    assert.equal(fs.existsSync(deadPidFile), false, "dead-PID stale temp file was swept");
    assert.equal(fs.existsSync(oldFile), false, "mtime>5m stale temp file was swept");
    assert.equal(fs.existsSync(freshLiveFile), true, "fresh live-PID temp file was preserved");
    fs.rmSync(freshLiveFile, { force: true });

    const leftovers = fs.readdirSync(wtDir).filter((name) => name.startsWith(".lh-biome-cfg-"));
    assert.deepEqual(leftovers, [], "worktree temp config cleaned up after run");
    assert.equal(typeof sweepStaleConfigs, "function");
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(wtDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HOOK_BIOME_COMPLEXITY_DISABLED=true opts out cleanly and legacy HOOK_BIOME_COMPLEXITY_ENABLED=false remains compatible", () => {
  const { dir } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    assert.equal(
      main(["bad.ts"], {
        ...process.env,
        BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG,
        HOOK_BIOME_COMPLEXITY_DISABLED: "true",
      }),
      0,
      "canonical HOOK_BIOME_COMPLEXITY_DISABLED=true skips complexity check",
    );
    assert.equal(
      main(["bad.ts"], {
        ...process.env,
        BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG,
        HOOK_BIOME_COMPLEXITY_ENABLED: "false",
      }),
      0,
      "legacy HOOK_BIOME_COMPLEXITY_ENABLED=false remains backward-compatible",
    );
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runLintHook(dir, env, file) {
  const remote = path.join(dir, ".git/info/lefthook-remotes/standards-main");
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  fs.symlinkSync(REPO_ROOT, remote);
  return spawnSync("sh", [path.join(remote, ".lefthook/pre-commit/standards-lint-js.sh"), file], {
    cwd: dir,
    env,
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
  test(`${mode} mode: the live complexity limits win over ${loser}`, () => {
    const { dir, env } = makeTempRepo();
    try {
      writeLoser(dir);
      fs.writeFileSync(
        path.join(dir, "automation.json"),
        JSON.stringify({ checks: { staticAnalysis: { mode } } }),
      );
      fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
      execFileSync("git", ["add", "-A"], { cwd: dir, env });
      const { status, stdout, stderr } = runLintHook(dir, env, "bad.ts");
      const output = stdout + stderr;
      assert.equal(status, 1, output);
      assert.match(output, /useMaxParams/u);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

test("the live complexity limits apply when no configuration is named", () => {
  const { dir } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    writeOlderSyncedCopy(dir);
    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    const { BIOME_COMPLEXITY_CONFIG: _unset, ...env } = process.env;
    assert.equal(main(["bad.ts"], env), 1);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function lintOwnBiomeConfig(sharedIncludes, ownIncludes) {
  const { dir, env } = makeTempRepo();
  try {
    const writeConfig = (name, config) =>
      fs.writeFileSync(path.join(dir, name), JSON.stringify(config));
    writeConfig("automation.json", { checks: {} });
    writeConfig("shared.json", { root: false, files: { includes: sharedIncludes } });
    writeConfig("biome.json", {
      root: true,
      extends: ["./shared.json"],
      files: { includes: ownIncludes },
    });
    const { status, stderr } = runLintHook(dir, env, "biome.json");
    return { status, reportsRule: stderr.includes("noBiomeFirstException") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a catch-all scope that no extended file repeats is not reported", () => {
  assert.deepEqual(lintOwnBiomeConfig(["src/**"], ["**", "!dist"]), {
    status: 0,
    reportsRule: false,
  });
});

test("a catch-all scope that an extended file repeats is reported", () => {
  assert.deepEqual(lintOwnBiomeConfig(["**"], ["**", "!dist"]), { status: 1, reportsRule: true });
});
