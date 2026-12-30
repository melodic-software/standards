import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  commitFiles,
  GIT_ENV,
  git,
  useRepository,
  writeFiles,
} from "../../policy-ratchets/test-repository.mjs";

const COMMAND = fileURLToPath(import.meta.resolve("./ast-grep-staged.mjs"));
const REPO_ROOT = path.resolve(path.dirname(COMMAND), "../../..");
const FILE = "src/flags.ts";
const comparisons = (...names) =>
  names.map((name) => `export const ${name}Off = ${name} === false;\n`).join("");

const TEST_RULES_DIR = fs.mkdtempSync(
  path.join(process.env.TMPDIR || "/tmp", "ast-grep-test-cfg-"),
);
process.on("exit", () => fs.rmSync(TEST_RULES_DIR, { recursive: true, force: true }));
writeFiles(TEST_RULES_DIR, {
  "sgconfig.yaml": "ruleDirs:\n  - rules\n",
  "rules/test-error-ts.yaml": [
    "id: no-boolean-literal-equality-ts",
    "language: TypeScript",
    "severity: warning",
    "metadata: { gate: new-only }",
    'message: "Do not compare with boolean literal. Not a fix: an `ast-grep-ignore` comment."',
    "rule:",
    "  pattern: $EXPR === false",
    "---",
    "id: reported-comparison",
    "language: TypeScript",
    "severity: error",
    "metadata: { gate: report }",
    "message: Drop the comparison.",
    "rule:",
    "  pattern: $EXPR === true",
    "",
  ].join("\n"),
  "rules/test-scoped-ts.yaml": [
    "id: scoped-comparison",
    "language: TypeScript",
    "severity: error",
    "metadata: { gate: new-only }",
    "message: Drop the comparison.",
    'files: ["src/**"]',
    "rule:",
    "  pattern: $EXPR !== true",
    "",
  ].join("\n"),
  "rules/test-error-go.yaml": [
    "id: positive-condition-first-go",
    "language: Go",
    "severity: error",
    "metadata: { gate: new-only }",
    'message: "Negated condition with else."',
    "rule:",
    "  pattern: if !$X { $$$A } else { $$$B }",
    "---",
    "id: positive-condition-first-go-error-check",
    "language: Go",
    "severity: error",
    "metadata: { gate: new-only }",
    'message: "Error check with else."',
    "rule:",
    "  pattern: if err != nil { $$$A } else { $$$B }",
    "",
  ].join("\n"),
});
const TEST_CONFIG = path.join(TEST_RULES_DIR, "sgconfig.yaml");
const TEST_HARNESS = path.join(TEST_RULES_DIR, "run-test-hook.mjs");
fs.writeFileSync(
  TEST_HARNESS,
  `import { runAstGrepStaged } from ${JSON.stringify(pathToFileURL(COMMAND).href)};\nrunAstGrepStaged(${JSON.stringify(TEST_CONFIG)});\n`,
  "utf8",
);

function stage(rootDir, files) {
  writeFiles(rootDir, files);
  git(rootDir, "add", "-A");
}

function runHookWith(env, rootDir, files) {
  return spawnSync(process.execPath, [TEST_HARNESS, ...files], {
    cwd: rootDir,
    encoding: "utf8",
    env: { ...GIT_ENV, ...env },
  });
}

const runHook = (rootDir, ...files) => runHookWith({}, rootDir, files);
const runOrgHook = (rootDir, ...files) =>
  spawnSync(process.execPath, [COMMAND, ...files], {
    cwd: rootDir,
    encoding: "utf8",
    env: { ...GIT_ENV },
  });

function assertPasses(run) {
  assert.deepEqual([run.status, run.stderr], [0, ""]);
}

test("a new banned comparison fails with its place, rule, remedy and counts", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { [FILE]: "export const on = true;\n" });
  stage(rootDir, { [FILE]: comparisons("a") });
  const { status, stderr } = runHook(rootDir, FILE);
  assert.equal(status, 1);
  assert.match(stderr, /^src\/flags\.ts:1: \[no-boolean-literal-equality-ts\] Do not compare/u);
  assert.match(stderr, /Not a fix: an `ast-grep-ignore` comment\./u);
  assert.match(stderr, /\n.*: \[no-boolean-literal-equality-ts\] 0 before, 1 now\.\n$/u);
});

test("the gate reports an error and blocks a new warning in the same file", (t) => {
  const { rootDir } = useRepository(t);
  const report = "export const on = value === true;\n";
  stage(rootDir, { [FILE]: report });
  const run = runHook(rootDir, FILE);
  assertPasses(run);
  assert.match(run.stdout, /flags\.ts:1: \[reported-comparison\] Drop the comparison/u);

  stage(rootDir, { [FILE]: report + comparisons("a") });
  assertFailsOnlyOn(runHook(rootDir, FILE), "no-boolean-literal-equality-ts");
});

test("an unnamed timeout is visible without failing the staged hook", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { [FILE]: "fetch(url, { timeout: 5000 });\n" });
  const run = runOrgHook(rootDir, FILE);
  assertPasses(run);
  assert.match(run.stdout, /flags\.ts:1: \[unnamed-limit-typescript\].*Not a fix:/u);
});

test("the first commit of a repository is judged as new", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { [FILE]: comparisons("a") });
  assert.equal(runHook(rootDir, FILE).status, 1);
});

test("an old banned comparison passes in an edited, moved or unchanged file", (t) => {
  const { rootDir } = useRepository(t);
  const old = `${comparisons("a")}export const one = 1;\nexport const two = 2;\n`;
  commitFiles(rootDir, { [FILE]: old });
  assertPasses(runHook(rootDir, FILE));

  stage(rootDir, { [FILE]: `export const zero = 0;\n${old}` });
  assertPasses(runHook(rootDir, FILE));

  git(rootDir, "mv", FILE, "src/switches.ts");
  assertPasses(runHook(rootDir, "src/switches.ts"));
});

const SCOPED = "export const off = value !== true;\n";
const REST = "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n";

test("a rule that reads only some folders knows the old findings there", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { [FILE]: SCOPED });
  stage(rootDir, { [FILE]: SCOPED + REST });
  assertPasses(runHook(rootDir, FILE));
  stage(rootDir, { [FILE]: SCOPED + SCOPED.replace("off", "alsoOff") });
  const run = runHook(rootDir, FILE);
  assertFailsOnlyOn(run, "scoped-comparison");
  assert.match(run.stderr, /1 before, 2 now\.\n$/u);
});

const SILENT = "try {\n  run();\n} catch {}\n";
for (const [from, run, finding, rule] of [
  ["tools/flags.ts", runHook, SCOPED, "scoped-comparison"],
  ["src/fixtures/flags.ts", runOrgHook, SILENT, "silent-catch-typescript"],
]) {
  test(`a file that moves out of ${from}, where ${rule} does not look, brings its findings as new`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, { [from]: finding + REST, "src/one.ts": "export {};\n" });
    git(rootDir, "mv", from, FILE);
    assertFailsOnlyOn(run(rootDir, FILE), rule);
  });
}

const STEP_FILE = ".github/workflows/a.yml";
const stepsOf = (...commands) =>
  `jobs:\n  a:\n    steps:\n${commands.map((command) => `      - run: ${command}\n`).join("")}`;
const scriptOf = (...commands) => commands.map((command) => `${command}\n`).join("");
const FORCED = "git push --force origin main";
for (const [file, textOf] of [
  [STEP_FILE, stepsOf],
  ["scripts/a.sh", scriptOf],
]) {
  test(`a rule that reads only some folders knows the old findings of ${file}`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, { [file]: textOf(FORCED) });
    stage(rootDir, { [file]: textOf("echo unrelated", FORCED) });
    assertPasses(runOrgHook(rootDir, file));
    stage(rootDir, { [file]: textOf(FORCED, FORCED) });
    const run = runOrgHook(rootDir, file);
    assertFailsOnlyOn(run, "raw-git-push-force");
    assert.match(run.stderr, /1 before, 2 now\.\n$/u);
  });
}

test("one more banned comparison beside an old one fails until the old count is back", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { [FILE]: comparisons("a") });
  stage(rootDir, { [FILE]: comparisons("a", "b") });
  const { status, stderr } = runHook(rootDir, FILE);
  assert.equal(status, 1);
  assert.match(stderr, / 1 before, 2 now\./u);

  stage(rootDir, { [FILE]: `${comparisons("a")}export const bOff = !b;\n` });
  assertPasses(runHook(rootDir, FILE));
});

test("a merge does not blame this branch for what the other side already had", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { [FILE]: "export const on = 1;\n", "notes.txt": "base\n" });
  git(rootDir, "checkout", "-q", "-b", "feature");
  commitFiles(rootDir, { "notes.txt": "feature\n" });
  git(rootDir, "checkout", "-q", "main");
  commitFiles(rootDir, { [FILE]: comparisons("a"), "notes.txt": "main\n" });
  git(rootDir, "checkout", "-q", "feature");
  assert.throws(() => git(rootDir, "merge", "main"));
  stage(rootDir, { "notes.txt": "both\n" });
  assertPasses(runHook(rootDir, FILE));

  stage(rootDir, { [FILE]: `${comparisons("a")}export const more = 1;\n` });
  assertPasses(runHook(rootDir, FILE));

  stage(rootDir, { [FILE]: comparisons("a", "b") });
  assert.equal(runHook(rootDir, FILE).status, 1);
});

const settings = (checks) => ({ "automation.json": JSON.stringify({ checks }) });
const staticAnalysis = (value) => settings({ staticAnalysis: value });
const excluding = (exclude) => staticAnalysis({ tools: { "ast-grep": { exclude } } });
const EXCLUSION = [{ glob: "src/*.ts", reason: "a captured source" }];
const OUT_OF_SCOPE = {
  "an exclude glob": excluding(EXCLUSION),
  "a tool that is switched off": staticAnalysis({ tools: { "ast-grep": { enabled: false } } }),
  "advisory mode": staticAnalysis({ mode: "advisory" }),
  "a shared mode over the mode of the tool": settings({
    runChecks: { astGrepMode: "advisory" },
    staticAnalysis: { tools: { "ast-grep": { mode: "enforcing" } } },
  }),
  "a shared check that is switched off": settings({ runChecks: { astGrep: false } }),
  "a shared check that is switched off with a reason": settings({
    runChecks: { astGrep: { enabled: false, reason: "no code" } },
  }),
};
for (const [name, looser] of Object.entries(OUT_OF_SCOPE)) {
  test(`${name} in automation.json holds here as in CI, once it is committed`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, looser);
    stage(rootDir, { [FILE]: comparisons("a") });
    assertPasses(runHook(rootDir, FILE));
    writeFiles(rootDir, staticAnalysis({ mode: "enforcing" }));
    assertPasses(runHook(rootDir, FILE));
    git(rootDir, "add", "-A");
    assert.equal(runHook(rootDir, FILE).status, 1);
  });

  test(`${name} does not excuse the commit that adds it, staged or not`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, staticAnalysis({ mode: "enforcing" }));
    stage(rootDir, { [FILE]: comparisons("a") });
    writeFiles(rootDir, looser);
    assert.equal(runHook(rootDir, FILE).status, 1);
    git(rootDir, "add", "-A");
    assert.equal(runHook(rootDir, FILE).status, 1);
  });
}

test("the settings in .github/automation.json hold when the root has none", (t) => {
  const { rootDir } = useRepository(t);
  const { "automation.json": text } = settings({ runChecks: { astGrep: false } });
  commitFiles(rootDir, { ".github/automation.json": text });
  stage(rootDir, { [FILE]: comparisons("a") });
  assertPasses(runHook(rootDir, FILE));
  stage(rootDir, staticAnalysis({ mode: "enforcing" }));
  assert.equal(runHook(rootDir, FILE).status, 1);
});

test("a wrong exclusion in .github/automation.json is reported in that file", (t) => {
  const { rootDir } = useRepository(t);
  const { "automation.json": text } = excluding("src/*.ts");
  stage(rootDir, { [FILE]: comparisons("a"), ".github/automation.json": text });
  const { status, stderr } = runHook(rootDir, FILE);
  assert.equal(status, 1);
  assert.match(stderr, /: \.github\/automation\.json: checks\.staticAnalysis/u);
});

const COMMITTED_SCOPES = {
  "the advisory mode": staticAnalysis({ mode: "advisory" }),
  "the exclusions": excluding(EXCLUSION),
};
for (const [name, committed] of Object.entries(COMMITTED_SCOPES)) {
  test(`switching the check off keeps ${name} of the last commit`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, committed);
    stage(rootDir, { [FILE]: comparisons("a"), ...settings({ runChecks: { astGrep: false } }) });
    assertPasses(runHook(rootDir, FILE));
  });
}

test("the commit that adds automation.json can bring its exclusions, as in CI", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { "notes.txt": "one\n" });
  stage(rootDir, { [FILE]: comparisons("a"), ...excluding(EXCLUSION) });
  assertPasses(runHook(rootDir, FILE));
});

const GO_FILE = "src/run.go";
const NEGATED = "positive-condition-first-go";
const ERROR_FIRST = "positive-condition-first-go-error-check";
const branches = (...conditions) =>
  `package src\n\nfunc run(ready bool, err error) {\n${conditions
    .map((condition) => `\tif ${condition} {\n\t\tstop()\n\t} else {\n\t\tgo_on()\n\t}\n`)
    .join("")}}\n`;
const WHOLE_FILE = [{ glob: "src/*.go", reason: "a captured source" }];
const ONE_RULE = [{ ...WHOLE_FILE[0], rule: NEGATED }];

function assertFailsOnlyOn({ status, stderr }, rule) {
  assert.equal(status, 1);
  assert.deepEqual([...new Set(stderr.match(/(?<=: \[)[\w-]+(?=\])/gu))], [rule]);
}

test("an exclusion of one rule leaves the other rules on in its files, and every rule elsewhere", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, excluding(ONE_RULE));
  stage(rootDir, { [GO_FILE]: branches("!ready"), "lib/run.go": branches("!ready") });
  assertPasses(runHook(rootDir, GO_FILE));
  assertFailsOnlyOn(runHook(rootDir, "lib/run.go"), NEGATED);
  stage(rootDir, { [GO_FILE]: branches("!ready", "err != nil") });
  assertFailsOnlyOn(runHook(rootDir, GO_FILE), ERROR_FIRST);
});

test("an exclusion of one rule does not excuse the commit that adds it", (t) => {
  const { rootDir } = useRepository(t);
  const added = { [GO_FILE]: branches("!ready"), ...excluding(ONE_RULE) };
  stage(rootDir, added);
  assertFailsOnlyOn(runHook(rootDir, GO_FILE), NEGATED);
  commitFiles(rootDir, { [GO_FILE]: "package src\n", ...excluding([]) });
  stage(rootDir, added);
  assertFailsOnlyOn(runHook(rootDir, GO_FILE), NEGATED);
});

test("an exclusion can be narrowed to one rule at once, but not widened to every rule", (t) => {
  const { rootDir } = useRepository(t);
  const both = { [GO_FILE]: branches("!ready", "err != nil") };
  commitFiles(rootDir, excluding(WHOLE_FILE));
  stage(rootDir, both);
  assertPasses(runHook(rootDir, GO_FILE));
  stage(rootDir, excluding(ONE_RULE));
  assertFailsOnlyOn(runHook(rootDir, GO_FILE), ERROR_FIRST);

  commitFiles(rootDir, { [GO_FILE]: "package src\n" });
  stage(rootDir, { ...both, ...excluding(WHOLE_FILE) });
  assert.equal(runHook(rootDir, GO_FILE).status, 1);
});

const MALFORMED = {
  "a plain glob": [["src/*.ts"], 'exclude\\[0\\] must be \\{ "glob"'],
  "an entry without a reason": [[...EXCLUSION, { glob: "a" }], 'exclude\\[1\\] must be \\{ "glob"'],
  "a blank rule": [[{ ...ONE_RULE[0], rule: " " }], 'exclude\\[0\\] must be \\{ "glob"'],
  "a misspelled rule key": [
    [{ ...WHOLE_FILE[0], rules: NEGATED }],
    'exclude\\[0\\] must be \\{ "glob".* and no other key',
  ],
  "one string": ["src/*.ts", 'exclude must be a list of \\{ "glob"'],
};
for (const [name, [exclude, problem]] of Object.entries(MALFORMED)) {
  test(`${name} under exclude fails with its place and its remedy`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, excluding(exclude));
    stage(rootDir, { [FILE]: comparisons("a") });
    const { status, stderr } = runHook(rootDir, FILE);
    assert.equal(status, 1);
    assert.match(
      stderr,
      new RegExp(
        `^standards-ast-grep: automation\\.json: checks\\.staticAnalysis\\.tools\\.ast-grep\\.${problem}.* Fix: .* Not a fix: `,
        "u",
      ),
    );
    stage(rootDir, { [FILE]: "export const on = true;\n", ...excluding(EXCLUSION) });
    assertPasses(runHook(rootDir, FILE));
  });
}

test("ast-grep that fails does not count as a clean scan", (t) => {
  const { parent, rootDir } = useRepository(t);
  stage(rootDir, { [FILE]: comparisons("a") });
  const tools = path.join(parent, "tools");
  writeFiles(tools, { "ast-grep": "#!/bin/sh\necho 'broken rule' >&2\nexit 2\n" });
  fs.chmodSync(path.join(tools, "ast-grep"), 0o755);
  const PATH = `${tools}${path.delimiter}${process.env.PATH}`;
  const { status, stderr } = runHookWith({ PATH }, rootDir, [FILE]);
  assert.deepEqual([status, stderr], [1, "standards-ast-grep: ast-grep exited 2: broken rule\n"]);
});

test("a folder that CI leaves out is left out here", (t) => {
  const { rootDir } = useRepository(t);
  const files = ["vendor/a.ts", "src/fixtures/b.ts", "node_modules/c.ts"];
  stage(rootDir, Object.fromEntries(files.map((file) => [file, comparisons("a")])));
  assertPasses(runHook(rootDir, ...files));
});

test("an unreadable automation.json fails with its remedy", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { [FILE]: comparisons("a"), "automation.json": "{" });
  const { status, stderr } = runHook(rootDir, FILE);
  assert.equal(status, 1);
  assert.match(stderr, /automation\.json is not valid JSON .* Fix: .* Not a fix: /u);
  git(rootDir, "commit", "-q", "-m", "break the settings");
  stage(rootDir, { [FILE]: "export const on = true;\n", ...staticAnalysis({}) });
  assertPasses(runHook(rootDir, FILE));
});

const NON_JS_RULES = [
  {
    name: "Python (.py)",
    file: "src/check.py",
    rule: "positive-condition-first-python",
    bad: "def pick(ok):\n    if not ok:\n        return 0\n    else:\n        return 1\n",
    good: "def pick(ok):\n    if ok:\n        return 1\n    else:\n        return 0\n",
  },
  {
    name: "Go (.go)",
    file: "src/check.go",
    rule: "positive-condition-first-go",
    bad: "package check\nfunc pick(ok bool) int {\n\tif !ok {\n\t\treturn 0\n\t} else {\n\t\treturn 1\n\t}\n}\n",
    good: "package check\nfunc pick(ok bool) int {\n\tif ok {\n\t\treturn 1\n\t} else {\n\t\treturn 0\n\t}\n}\n",
  },
  {
    name: "C# (.cs)",
    file: "src/Check.cs",
    rule: "positive-condition-first-csharp",
    bad: "class Check { int Pick(bool ok) { if (!ok) { return 0; } else { return 1; } } }\n",
    good: "class Check { int Pick(bool ok) { if (ok) { return 1; } else { return 0; } } }\n",
  },
  {
    name: "Shell (.sh)",
    file: "src/check.sh",
    rule: "positive-condition-first-shell",
    bad: '#!/usr/bin/env bash\nif [ "$a" != "b" ]; then\n  echo no\nelse\n  echo yes\nfi\n',
    good: '#!/usr/bin/env bash\nif [ "$a" = "b" ]; then\n  echo yes\nelse\n  echo no\nfi\n',
  },
  {
    name: "Lua (.lua)",
    file: "src/check.lua",
    rule: "positive-condition-first-lua",
    bad: "local function pick(ok)\n  if not ok then\n    return 0\n  else\n    return 1\n  end\nend\n",
    good: "local function pick(ok)\n  if ok then\n    return 1\n  else\n    return 0\n  end\nend\n",
  },
];

for (const { name, file, rule, bad, good } of NON_JS_RULES) {
  test(`org ast-grep config treats ${name} positive-condition-first warnings as non-blocking`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, { [file]: good });
    assertPasses(runOrgHook(rootDir, file));

    stage(rootDir, { [file]: bad });
    const scan = spawnSync(
      path.join(REPO_ROOT, "node_modules/.bin/ast-grep"),
      [
        "scan",
        "--config",
        path.join(REPO_ROOT, "components/ast-grep/sgconfig.yaml"),
        "--json",
        file,
      ],
      { cwd: rootDir, encoding: "utf8" },
    );
    const findings = JSON.parse(scan.stdout || "[]");
    assert.ok(
      findings.some((finding) => finding.ruleId === rule && finding.severity === "warning"),
      `expected ${rule} warning finding from org ast-grep config, got: ${scan.stdout}`,
    );
    assertPasses(runOrgHook(rootDir, file));
  });
}

test("org ast-grep config allows JS/TS union and JSON === false comparisons without blocking", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { [FILE]: comparisons("a") });
  assertPasses(runOrgHook(rootDir, FILE));
});

test("ast-grep-staged entrypoint executes when invoked through a symlinked directory", (t) => {
  const { rootDir } = useRepository(t);
  const tempDir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "ast-grep-symlink-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const binDir = path.join(tempDir, "bin");
  fs.mkdirSync(binDir);
  const fakeAstGrep = path.join(binDir, "ast-grep");
  fs.writeFileSync(
    fakeAstGrep,
    [
      "#!/usr/bin/env node",
      'process.stdout.write(JSON.stringify([{ file: "src/flags.ts", ruleId: "symlink-entrypoint-proof", severity: "error", metadata: { gate: "new-only" }, message: "ran via symlink", range: { start: { line: 0 } } }]));',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const symlinkDir = path.join(tempDir, "lib-link");
  fs.symlinkSync(path.dirname(COMMAND), symlinkDir);
  const symlinkCommand = path.join(symlinkDir, path.basename(COMMAND));
  commitFiles(rootDir, { "notes.txt": "one\n" });
  stage(rootDir, { [FILE]: comparisons("a") });
  const run = spawnSync(process.execPath, [symlinkCommand, FILE], {
    cwd: rootDir,
    encoding: "utf8",
    env: { ...GIT_ENV, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` },
  });
  assert.equal(
    run.status,
    1,
    `expected symlinked entrypoint to execute ast-grep, stderr: ${run.stderr}`,
  );
  assert.match(run.stderr, /src\/flags\.ts:1: \[symlink-entrypoint-proof\] ran via symlink/u);
});
