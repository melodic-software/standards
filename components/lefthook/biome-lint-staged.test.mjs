import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  commitFiles,
  GIT_ENV,
  git,
  useRepository,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
import { lintFiles, resolveBiome } from "./lib/biome-findings.mjs";

const STANDARDS = path.resolve(import.meta.dirname, "../..");
const FILE = "src/app.js";
const log = (value) => `console.log(${value});\n`;
const settings = (mode) => ({
  "automation.json": JSON.stringify({
    checks: { staticAnalysis: { mode: "enforcing", tools: { biome: { mode } } } },
  }),
});

function useConsumer(t, files) {
  const { rootDir } = useRepository(t);
  const remote = path.join(rootDir, ".git/info/lefthook-remotes/standards-main");
  fs.mkdirSync(path.dirname(remote), { recursive: true });
  fs.symlinkSync(STANDARDS, remote, "junction");
  commitFiles(rootDir, { ...settings("auto"), ...files });
  return rootDir;
}

function runHook(rootDir, targets, env = {}) {
  const hook =
    ".git/info/lefthook-remotes/standards-main/.lefthook/pre-commit/standards-lint-js.sh";
  return spawnSync("sh", [path.join(rootDir, hook), ...targets], {
    cwd: rootDir,
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
  });
}

function commitHook(rootDir, files, { env, targets = Object.keys(files) } = {}) {
  writeFiles(rootDir, files);
  git(rootDir, "add", "-A");
  return runHook(rootDir, targets, env);
}

const joinOutput = ({ stdout, stderr }) => (stdout + stderr).replaceAll("\\", "/");

const LEFT_OUT =
  /^standards-lint-js: left out (\d+) finding\(s\) that these files already had before this commit\./mu;

function assertPasses({ status, stderr }, leftOut) {
  assert.equal(status, 0, stderr);
  assert.equal(LEFT_OUT.exec(stderr)?.[1], leftOut);
}

test("an old error passes, and the hook says that it was left out", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  assertPasses(commitHook(rootDir, { [FILE]: `export const a = 1;\n${log(1)}` }), "1");
});

test("a repository without automation.json keeps to its own rules", (t) => {
  const rootDir = useConsumer(t, {});
  git(rootDir, "rm", "-q", "automation.json");
  commitFiles(rootDir, { "biome.json": "{}\n" });
  const { status, stdout, stderr } = commitHook(rootDir, { [FILE]: log(1) });
  assert.equal(status, 0, stderr);
  assert.match(stdout + stderr, /Checked 1 file/u);
});

test("a file without errors passes without a message", (t) => {
  const run = commitHook(useConsumer(t, {}), { [FILE]: "export const a = 1;\n" });
  assert.deepEqual([run.status, run.stderr], [0, ""]);
});

test("a new error beside an old one is refused with its place, rule and remedy", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  const { status, stderr } = commitHook(rootDir, { [FILE]: `${log(1)}debugger;\n` });
  assert.equal(status, 1);
  assert.match(
    stderr,
    /^src\/app\.js:2: \[lint\/suspicious\/noDebugger\] This is an unexpected use of the debugger/mu,
  );
  assert.match(stderr, /^src\/app\.js: \[lint\/suspicious\/noDebugger\] 0 before, 1 now\.$/mu);
  assert.match(stderr, /^standards-lint-js: Fix .* Not a fix: /mu);
  assert.doesNotMatch(stderr, /noConsole/u);
  assert.equal(LEFT_OUT.exec(stderr)?.[1], "1");
  assertPasses(commitHook(rootDir, { [FILE]: `${log(1)}export const a = 1;\n` }), "1");
});

test("only the new one of two errors of the same rule is listed", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  const { status, stderr } = commitHook(rootDir, { [FILE]: log(2) + log(1) });
  assert.equal(status, 1);
  assert.match(stderr, /^src\/app\.js:1: \[lint\/suspicious\/noConsole\] /mu);
  assert.doesNotMatch(stderr, /^src\/app\.js:2: /mu);
  assert.match(stderr, / 1 before, 2 now\.$/mu);
});

test("unstaged lines above an old and a new error keep each error on its own line", (t) => {
  const tail = "export const a = 1;\n";
  const rootDir = useConsumer(t, { [FILE]: log(1) + tail });
  const staged = log(1) + log(2) + tail;
  writeFiles(rootDir, { [FILE]: staged });
  git(rootDir, "add", FILE);
  const unstaged = "export const b = 2;\nexport const c = 3;\n";
  writeFiles(rootDir, { [FILE]: unstaged + staged });
  const { status, stderr } = runHook(rootDir, [FILE]);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /^src\/app\.js:4: \[lint\/suspicious\/noConsole\] /mu);
  assert.doesNotMatch(stderr, /^src\/app\.js:3: /mu);
  assert.match(stderr, / 1 before, 2 now\.$/mu);
});

test("a second copy of an old error is refused", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  const { status, stderr } = commitHook(rootDir, { [FILE]: log(1) + log(1) });
  assert.equal(status, 1);
  assert.match(stderr, / 1 before, 2 now\.$/mu);
});

test("a renamed file with an old error passes, and one more error in it is refused", (t) => {
  const old = `export const one = 1;\nexport const two = 2;\nexport const three = 3;\n${log(1)}`;
  const rootDir = useConsumer(t, { [FILE]: old });
  git(rootDir, "mv", FILE, "src/main.js");
  assertPasses(commitHook(rootDir, { "src/main.js": old }), "1");
  assert.equal(commitHook(rootDir, { "src/main.js": old + log(2) }).status, 1);
});

test("a new file with an error is refused", (t) => {
  const { status, stderr } = commitHook(useConsumer(t, {}), { [FILE]: log(1) });
  assert.equal(status, 1);
  assert.match(stderr, / 0 before, 1 now\.$/mu);
});

const assertNonNull = (name) =>
  `export const ${name} = (value: string | null): string => value!;\n`;

for (const mode of ["auto", "enforcing"]) {
  test(`a new warning is refused in ${mode} mode, as in CI`, (t) => {
    const rootDir = useConsumer(t, settings(mode));
    const run = commitHook(rootDir, { "src/app.ts": assertNonNull("one") });
    assert.equal(run.status, 1);
    assert.match(joinOutput(run), /lint\/style\/noNonNullAssertion/u);
  });
}

for (const mode of ["auto", "enforcing"]) {
  test(`imports that are not sorted are refused in ${mode} mode, unless a comment says why`, (t) => {
    const imports =
      'import b from "./b.js";\nimport a from "./a.js";\n\nexport const c = [a, b];\n';
    const rootDir = useConsumer(t, settings(mode));
    const run = commitHook(rootDir, { [FILE]: imports });
    assert.equal(run.status, 1);
    assert.match(joinOutput(run), /assist\/source\/organizeImports/u);
    const reason =
      "// biome-ignore assist/source/organizeImports: false-positive: b must load first\n";
    assert.equal(commitHook(rootDir, { [FILE]: reason + imports }).status, 0);
  });
}

const UNFORMATTED = {
  "app.js": "export const a = [1,\n 2];\n",
  "page.css": "a{color:red}\n",
  "page.html":
    '<!doctype html>\n<html lang="en"><head><title>a</title></head><body><p>a</p></body></html>\n',
};

for (const mode of ["auto", "enforcing"]) {
  test(`files that are not formatted are left to standards-format-js in ${mode} mode`, (t) => {
    const { status, stdout, stderr } = commitHook(useConsumer(t, settings(mode)), UNFORMATTED);
    assert.equal(status, 0, stdout + stderr);
  });
}

test("an old warning passes, and one more or one moved to a new file is refused", (t) => {
  const rootDir = useConsumer(t, { "src/app.ts": assertNonNull("one") });
  assertPasses(
    commitHook(rootDir, { "src/app.ts": `${assertNonNull("one")}export const a = 1;\n` }),
    "1",
  );
  const more = commitHook(rootDir, { "src/app.ts": assertNonNull("one") + assertNonNull("two") });
  assert.equal(more.status, 1);
  assert.match(
    more.stderr,
    /^src\/app\.ts: \[lint\/style\/noNonNullAssertion\] 1 before, 2 now\.$/mu,
  );
  const moved = { "src/app.ts": "export const a = 1;\n", "src/part.ts": assertNonNull("one") };
  const { status, stderr } = commitHook(rootDir, moved);
  assert.equal(status, 1);
  assert.match(stderr, /^src\/part\.ts: .* 0 before, 1 now\.$/mu);
});

const tooManyParameters = (name) =>
  `export const ${name} = (a, b, c, d, e, f) => a + b + c + d + e + f;\n`;

test("the complexity limits compare in the same way, unless they are switched off", (t) => {
  const rootDir = useConsumer(t, { [FILE]: tooManyParameters("one") });
  assertPasses(
    commitHook(rootDir, { [FILE]: `${tooManyParameters("one")}export const a = 1;\n` }),
    "1",
  );
  const more = { [FILE]: tooManyParameters("one") + tooManyParameters("two") };
  const { status, stderr } = commitHook(rootDir, more);
  assert.equal(status, 1);
  assert.match(stderr, /For useMaxParams, group related arguments into one object\./u);
  const env = { HOOK_BIOME_COMPLEXITY_DISABLED: "true" };
  assertPasses(commitHook(rootDir, more, { env }), undefined);
});

test("an override of the repository applies to the old content too", (t) => {
  const overrides = [
    { includes: ["src/**"], linter: { rules: { suspicious: { noAlert: "error" } } } },
  ];
  const rootDir = useConsumer(t, {
    "biome.json": JSON.stringify({ root: true, overrides }),
    [FILE]: "alert(1);\n",
  });
  assertPasses(commitHook(rootDir, { [FILE]: "alert(1);\nexport const a = 1;\n" }), "1");
});

const FLOATING = "lint/nursery/noFloatingPromises";
const ASYNC_GO =
  "export async function go(n: number): Promise<number> {\n  return await Promise.resolve(n);\n}\n";
const IMPORT_GO = 'import { go } from "./go.ts";\n\n';
const callsTo = (first, second) =>
  `${IMPORT_GO}export function sync(save: (n: number) => Promise<void>): void {\n  ${first}\n  ${second}\n}\n`;
const useTyped = (t, content) => useConsumer(t, { "src/go.ts": ASYNC_GO, "src/use.ts": content });

test("an edited old error that Biome sees only through another file is left to CI, without a count", (t) => {
  const rootDir = useTyped(t, `${IMPORT_GO}go(1);\n`);
  const run = commitHook(rootDir, { "src/use.ts": `${IMPORT_GO}go(2);\n` });
  assertPasses(run, undefined);
  assert.match(
    run.stderr,
    /^standards-lint-js: did not compare 1 finding\(s\) .* CI compares them /mu,
  );
  assert.match(run.stderr, /^src\/use\.ts:3: \[lint\/nursery\/noFloatingPromises\] /mu);
  assert.doesNotMatch(run.stderr, /before, \d+ now/u);
});

test("an error that Biome sees only through another file is refused in a new file", (t) => {
  const rootDir = useConsumer(t, { "src/go.ts": ASYNC_GO });
  const { status, stderr } = commitHook(rootDir, { "src/use.ts": `${IMPORT_GO}go(1);\n` });
  assert.equal(status, 1);
  assert.ok(stderr.includes(`src/use.ts: [${FLOATING}] 0 before, 1 now.`), stderr);
});

test("an old error of another file does not hide a new error of the same rule", (t) => {
  const rootDir = useTyped(t, callsTo("go(1);", "save.name;"));
  const { status, stderr } = commitHook(rootDir, { "src/use.ts": callsTo("go(1);", "save(1);") });
  assert.equal(status, 1);
  assert.ok(stderr.includes(`src/use.ts: [${FLOATING}] 0 before, 1 now.`), stderr);
  assert.match(stderr, /^standards-lint-js: did not compare 1 finding/mu);
});

test("two errors of one rule on one line are told apart by their columns", (t) => {
  const rootDir = useTyped(t, callsTo("go(1);", "save.name;"));
  const change = { "src/use.ts": callsTo("go(1); save(1);", "save.name;") };
  const { status, stderr } = commitHook(rootDir, change);
  assert.equal(status, 1);
  assert.ok(stderr.includes(`src/use.ts: [${FLOATING}] 0 before, 1 now.`), stderr);
  assert.match(stderr, /^standards-lint-js: did not compare 1 finding/mu);
});

test("an edited old error passes beside an old error of another file", (t) => {
  const rootDir = useTyped(t, callsTo("go(1);", "save(1);"));
  const run = commitHook(rootDir, { "src/use.ts": callsTo("go(1);", "save(2);") });
  assertPasses(run, "1");
});

test("the settings of a folder apply to the old content too", (t) => {
  const noConsole = { level: "error", options: { allow: ["log", "error"] } };
  const rootDir = useConsumer(t, {
    "pkg/biome.json": JSON.stringify({
      extends: "//",
      linter: { rules: { suspicious: { noConsole } } },
    }),
    "pkg/app.js": log(1) + log(2),
  });
  const { status, stderr } = commitHook(rootDir, {
    "pkg/app.js": `${log(1)}${log(2)}console.info(3);\n`,
  });
  assert.equal(status, 1);
  assert.match(stderr, / 0 before, 1 now\.$/mu);
});

test("the dependencies in package.json apply to the old content too", (t) => {
  const effect = (value) =>
    `import { useEffect } from "react";\nexport function useLog(name) {\n  useEffect(() => document.write(name + ${value}), []);\n}\n`;
  const rootDir = useConsumer(t, {
    "package.json": JSON.stringify({ dependencies: { react: "19.0.0" } }),
    [FILE]: effect(1),
  });
  assertPasses(commitHook(rootDir, { [FILE]: effect(2) }), "1");
});

test("a merge does not blame this branch for what the other side already had", (t) => {
  const rootDir = useConsumer(t, { [FILE]: "export const a = 1;\n", "notes.txt": "base\n" });
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, { "notes.txt": "feature\n" });
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, { [FILE]: log(1), "notes.txt": "main\n" });
  git(rootDir, "checkout", "-q", "feature");
  assert.throws(() => git(rootDir, "merge", "main"));
  assertPasses(commitHook(rootDir, { "notes.txt": "both\n" }, { targets: [FILE] }), "1");
  assertPasses(commitHook(rootDir, { [FILE]: `${log(1)}export const b = 1;\n` }), "1");
  assert.equal(commitHook(rootDir, { [FILE]: log(1) + log(2) }).status, 1);
});

test("in a repository without a commit every error is new", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  git(rootDir, "update-ref", "-d", "HEAD");
  assert.equal(commitHook(rootDir, { [FILE]: log(1) }).status, 1);
});

for (const [name, old] of [
  ["error", log(1)],
  ["complexity finding", tooManyParameters("one")],
]) {
  test(`enforcing mode still refuses an old ${name}`, (t) => {
    const rootDir = useConsumer(t, { ...settings("enforcing"), [FILE]: old });
    const { status, stderr } = commitHook(rootDir, { [FILE]: `${old}export const a = 1;\n` });
    assert.equal(status, 1);
    assert.doesNotMatch(stderr, LEFT_OUT);
  });
}

test("enforcing mode leaves the complexity limits out when they are switched off", (t) => {
  const rootDir = useConsumer(t, settings("enforcing"));
  const change = { [FILE]: tooManyParameters("one") };
  const env = { HOOK_BIOME_COMPLEXITY_DISABLED: "true" };
  assert.equal(commitHook(rootDir, change, { env }).status, 0);
});

for (const mode of ["enforcing", "auto"]) {
  test(`${mode} mode: biome.json cannot turn the complexity limits off`, (t) => {
    const rules = { complexity: { useMaxParams: "off" } };
    const rootDir = useConsumer(t, {
      ...settings(mode),
      "biome.json": JSON.stringify({ linter: { rules } }),
    });
    const { status, stdout, stderr } = commitHook(rootDir, { [FILE]: tooManyParameters("one") });
    assert.equal(status, 1);
    assert.match(stdout + stderr, /useMaxParams/u);
  });
}

for (const [description, sharedIncludes, status] of [
  ["does not repeat is accepted", ["!out"], 0],
  ["repeats is reported", ["**"], 1],
]) {
  test(`a catch-all scope that an extended file ${description}`, (t) => {
    const scope = (includes) => ({ files: { includes } });
    const rootDir = useConsumer(t, {
      "shared.json": JSON.stringify({ root: false, ...scope(sharedIncludes) }),
    });
    const run = commitHook(rootDir, {
      "biome.json": JSON.stringify({ extends: ["./shared.json"], ...scope(["**", "!dist"]) }),
    });
    assert.equal(run.status, status);
    assert.equal(run.stderr.includes("noBiomeFirstException"), status === 1);
  });
}

const turnOff = (...names) => ({
  linter: { rules: { suspicious: Object.fromEntries(names.map((name) => [name, "off"])) } },
});

const ALLOWLIST =
  /^biome\.json: files\.includes lists what to check \((.+)\), .* Fix: .* Not a fix: /u;

for (const mode of ["enforcing", "auto"]) {
  for (const [description, own, inherited, named] of [
    ["names folders", ["src/**", "test/**", "!dist"], [], "src/**, test/**"],
    ["names file types", ["**/*.{js,ts}"], [], "**/*.{js,ts}"],
    ["adds a folder to the catch-all", ["**", "src/**"], [], "src/**"],
    ["extends a file that names folders", ["**"], ["src/**"], "src/**"],
  ]) {
    test(`${mode} mode refuses a scope that ${description}, and names the patterns in one line`, (t) => {
      const rootDir = useConsumer(t, {
        ...settings(mode),
        "biome.json": JSON.stringify({ extends: ["./shared.json"], files: { includes: own } }),
        "shared.json": JSON.stringify({ root: false, files: { includes: inherited } }),
      });
      const { status, stderr } = commitHook(rootDir, { [FILE]: "export const a = 1;\n" });
      assert.equal(status, 1);
      assert.equal(stderr.trimEnd().split("\n").length, 1, stderr);
      assert.equal(ALLOWLIST.exec(stderr)?.[1], named, stderr);
    });
  }

  for (const catchAll of ["**", "**/*"]) {
    test(`${mode} mode checks a new folder when the scope is ${catchAll} with exclusions, also next to an override for some files`, (t) => {
      const rootDir = useConsumer(t, {
        ...settings(mode),
        "biome.json": JSON.stringify({
          files: { includes: [catchAll, "!**/{dist,out}", "!!vendor/**"] },
          overrides: [{ includes: ["src/**"], ...turnOff("noConsole") }],
        }),
      });
      const run = commitHook(rootDir, {
        [FILE]: log(1),
        "new/app.js": log(1),
        "dist/app.js": log(1),
        "vendor/app.js": log(1),
      });
      const output = joinOutput(run);
      assert.equal(run.status, 1, output);
      assert.match(output, /new\/app\.js:1.*noConsole/u);
      assert.doesNotMatch(output, /(?:src|dist|vendor)\/app\.js/u);
    });
  }
}

const OWN_RULES = "config/own.json";

for (const mode of ["enforcing", "auto"]) {
  for (const prefix of ["./", ""]) {
    test(`${mode} mode: the repository changes the shared rules in biome.json and in what it extends as ${prefix}${OWN_RULES}`, (t) => {
      const rootDir = useConsumer(t, {
        ...settings(mode),
        "biome.json": JSON.stringify({
          extends: [prefix + OWN_RULES, "@example/biome-config/biome.json"],
          files: { includes: ["**", "!generated"] },
          ...turnOff("noConsole"),
        }),
        [OWN_RULES]: JSON.stringify({ root: false, ...turnOff("noDoubleEquals") }),
        "node_modules/@example/biome-config/package.json": '{ "name": "@example/biome-config" }',
        "node_modules/@example/biome-config/biome.json": JSON.stringify({
          root: false,
          ...turnOff("noGlobalIsNan"),
        }),
      });
      const run = commitHook(rootDir, {
        [FILE]: `${log(1)}debugger;\nexport const b = 1 == 2 || isNaN(1);\n`,
        "generated/app.js": "debugger;\n",
      });
      const output = joinOutput(run);
      assert.equal(run.status, 1, output);
      assert.match(output, /src\/app\.js:2.*noDebugger/u);
      assert.doesNotMatch(output, /noConsole|noGlobalIsNan|noDoubleEquals|generated/u);
    });
  }
}

test("Biome itself reports an extends that is not a list of texts", (t) => {
  for (const malformed of [OWN_RULES, [5, `./${OWN_RULES}`]]) {
    const rootDir = useConsumer(t, {
      ...settings("enforcing"),
      "biome.json": JSON.stringify({ extends: malformed }),
      [OWN_RULES]: '{ "root": false }',
    });
    const { status, stderr } = commitHook(rootDir, { [FILE]: "export const a = 1;\n" });
    assert.equal(status, 1);
    assert.match(stderr, /rejects its configuration; its error is above\. Fix: /u);
  }
});

test("a configuration that Biome rejects does not count as a clean file", (t) => {
  const rootDir = useConsumer(t, { "biome.json": '{ "root": true, "nope": 1 }' });
  const { status, stderr } = commitHook(rootDir, { [FILE]: "export const a = 1;\n" });
  assert.equal(status, 2);
  assert.match(stderr, /rejects its configuration; its error is above\. Fix: /u);
});

const LAUNCHER = "node_modules/.bin/biome";

test("Biome that breaks during the comparison does not count as a clean file", (t) => {
  const rootDir = useConsumer(t, { ".gitignore": "node_modules/\n" });
  writeFiles(rootDir, { [LAUNCHER]: "#!/bin/sh\necho 'broken rule' >&2\nexit 2\n" });
  fs.chmodSync(path.join(rootDir, LAUNCHER), 0o755);
  const { status, stderr } = commitHook(rootDir, { [FILE]: log(1) });
  assert.equal(status, 2);
  assert.match(stderr, /^standards-lint-js: biome exited 2: broken rule$/mu);
});

for (const [description, packages, expected] of [
  ["starts the program of the one installed platform package", ["cli-win32-x64/biome.exe"], 0],
  [
    "leaves the choice between two platform packages to the launcher",
    ["cli-linux-x64/biome", "cli-linux-x64-musl/biome"],
    null,
  ],
  ["starts the launcher without a platform package", [], null],
]) {
  test(`the hook ${description}`, (t) => {
    const { rootDir } = useRepository(t);
    const programs = packages.map((name) => `node_modules/@biomejs/${name}`);
    writeFiles(rootDir, Object.fromEntries([LAUNCHER, ...programs].map((name) => [name, ""])));
    assert.equal(
      resolveBiome(rootDir, LAUNCHER),
      path.join(rootDir, programs[expected] ?? LAUNCHER),
    );
  });
}

test("Biome that fails does not count as a clean lint", (t) => {
  const { rootDir } = useRepository(t);
  const biomeCmd = path.join(rootDir, "biome-shim");
  fs.writeFileSync(biomeCmd, "#!/bin/sh\necho 'broken rule' >&2\nexit 2\n", { mode: 0o755 });
  assert.throws(() => lintFiles({ rootDir, configPath: "biome.json", files: ["a.ts"], biomeCmd }), {
    message: "biome exited 2: broken rule",
  });
});

const listBiomeFolders = (rootDir) =>
  fs.readdirSync(path.join(rootDir, ".git")).filter((name) => /biome/u.test(name));

test("nothing is left behind in the git directory", (t) => {
  const rootDir = useConsumer(t, { [FILE]: log(1) });
  commitHook(rootDir, { [FILE]: log(1) + log(2) });
  assert.deepEqual(listBiomeFolders(rootDir), []);
});

const skip = process.platform === "win32" && "Windows ends a process without a signal";
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  test(`${signal} leaves no configuration in the git directory`, { skip }, async (t) => {
    const rootDir = useConsumer(t, { [FILE]: log(1) });
    const biome = path.join(rootDir, "biome-shim");
    fs.writeFileSync(biome, "#!/bin/sh\necho started\nsleep 1\n", { mode: 0o755 });
    const run = path.join(STANDARDS, "components/lefthook/lib/biome-run.mjs");
    const child = spawn(process.execPath, [run, "standards-format-js", "format", "format", FILE], {
      cwd: rootDir,
      env: { ...GIT_ENV, BIOME_BIN: biome },
    });
    await once(child.stdout, "data");
    assert.equal(listBiomeFolders(rootDir).length, 1);
    child.kill(signal);
    await once(child, "close");
    assert.deepEqual(listBiomeFolders(rootDir), []);
  });
}
