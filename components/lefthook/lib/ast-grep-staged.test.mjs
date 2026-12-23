import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  commitFiles,
  GIT_ENV,
  git,
  useRepository,
  writeFiles,
} from "../../policy-ratchets/test-repository.mjs";

const COMMAND = fileURLToPath(import.meta.resolve("./ast-grep-staged.mjs"));
const FILE = "src/flags.ts";
const comparisons = (...names) =>
  names.map((name) => `export const ${name}Off = ${name} === false;\n`).join("");

function stage(rootDir, files) {
  writeFiles(rootDir, files);
  git(rootDir, "add", "-A");
}

function runHook(rootDir, ...files) {
  return spawnSync(process.execPath, [COMMAND, ...files], {
    cwd: rootDir,
    encoding: "utf8",
    env: GIT_ENV,
  });
}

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

const settings = (checks) => JSON.stringify({ checks });
const staticAnalysis = (value) => settings({ staticAnalysis: value });
const EXCLUSION = [{ glob: "src/*.ts", reason: "a captured source" }];
const OUT_OF_SCOPE = {
  "an exclude glob": staticAnalysis({ tools: { "ast-grep": { exclude: EXCLUSION } } }),
  "a tool that is switched off": staticAnalysis({ tools: { "ast-grep": { enabled: false } } }),
  "advisory mode": staticAnalysis({ mode: "advisory" }),
  "a shared check that is switched off": settings({ runChecks: { astGrep: false } }),
};
for (const [name, automation] of Object.entries(OUT_OF_SCOPE)) {
  test(`${name} in automation.json holds here as in CI`, (t) => {
    const { rootDir } = useRepository(t);
    stage(rootDir, { [FILE]: comparisons("a"), "automation.json": automation });
    assertPasses(runHook(rootDir, FILE));
    writeFiles(rootDir, { "automation.json": staticAnalysis({ mode: "enforcing" }) });
    assert.equal(runHook(rootDir, FILE).status, 1);
  });
}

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
});
