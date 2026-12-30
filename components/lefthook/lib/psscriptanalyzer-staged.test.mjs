import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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

const COMMAND = fileURLToPath(import.meta.resolve("./psscriptanalyzer-staged.mjs"));
const RULE = "PositiveConditionFirst";
const NEGATED = "if (-not $ready) { 'wait' } else { 'go' }\n";
const SWAPPED = "if ($ready) { 'go' } else { 'wait' }\n";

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

const staticAnalysis = (value) => ({
  "automation.json": JSON.stringify({ checks: { staticAnalysis: value } }),
});
const excluding = (...exclude) => staticAnalysis({ tools: { psscriptanalyzer: { exclude } } });

test("a new finding fails with its place, rule and counts, and swapping the branches clears it", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, { "src/run.ps1": `$ready = 1\n${NEGATED}` });
  const { status, stderr } = runHook(rootDir, "src/run.ps1");
  assert.equal(status, 1, stderr);
  assert.match(stderr, /^src\/run\.ps1:2: \[PositiveConditionFirst\] .*swap the branches/u);
  assert.match(stderr, /\nsrc\/run\.ps1: \[PositiveConditionFirst\] 0 before, 1 now\.\n$/u);
  stage(rootDir, { "src/run.ps1": SWAPPED });
  assertPasses(runHook(rootDir, "src/run.ps1"));
});

test("a timeout warns without blocking or excusing another rule", (t) => {
  const { rootDir } = useRepository(t);
  const file = "src/run.ps1";
  const timeout = "Wait-Process -Timeout 30\n";
  stage(rootDir, { [file]: timeout });
  const run = runHook(rootDir, file);
  assertPasses(run);
  assert.match(run.stdout, /run\.ps1:1: \[UnnamedTimeout\].*Not a fix:/u);

  stage(rootDir, { [file]: `# SuppressMessage\n${timeout}${NEGATED}` });
  const mixed = runHook(rootDir, file);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stdout, /run\.ps1:2: \[UnnamedTimeout\]/u);
  assert.match(mixed.stderr, /PositiveConditionFirst/u);
  assert.doesNotMatch(mixed.stderr, /UnnamedTimeout/u);
});

test("the report skips tests, fixtures and third-party or generated files", (t) => {
  const { rootDir } = useRepository(t);
  const files = [
    "src/Run.Tests.ps1",
    "tests/run.ps1",
    "fixtures/run.ps1",
    "run-browser-driver.ps1",
    "vendor/run.ps1",
    "src/run.generated.ps1",
  ];
  stage(rootDir, Object.fromEntries(files.map((file) => [file, "Wait-Process -Timeout 30\n"])));
  const run = runHook(rootDir, ...files);
  assertPasses(run);
  assert.equal(run.stdout, "");
});

test("an old finding passes in a renamed file until the file has one more", (t) => {
  const { rootDir } = useRepository(t);
  const old = `${NEGATED}$one = 1\n$two = 2\n$three = 3\n`;
  commitFiles(rootDir, { "old.ps1": old });
  git(rootDir, "mv", "old.ps1", "é[1].ps1");
  stage(rootDir, { "é[1].ps1": `$zero = 0\n${old}` });
  assertPasses(runHook(rootDir, "é[1].ps1"));
  stage(rootDir, { "é[1].ps1": `${NEGATED}${old}` });
  assert.match(runHook(rootDir, "é[1].ps1").stderr, /^é\[1\]\.ps1: .* 1 before, 2 now\.$/mu);
});

test("a file that moves out of a skipped folder brings its findings as new", (t) => {
  const { rootDir } = useRepository(t);
  const rest = "$one = 1\n$two = 2\n$three = 3\n";
  commitFiles(rootDir, { "tests/run.ps1": `Wait-Process -Timeout 30\n${rest}`, "src/a.ps1": rest });
  git(rootDir, "mv", "tests/run.ps1", "src/run.ps1");
  const run = runHook(rootDir, "src/run.ps1");
  assertPasses(run);
  assert.match(run.stdout, /\[UnnamedTimeout\] 0 before, 1 now\./u);
});

test("a syntax error and a suppressed finding do not fail here", (t) => {
  const { rootDir } = useRepository(t);
  const suppression = `[Diagnostics.CodeAnalysis.SuppressMessageAttribute('${RULE}', '')]\nparam()\n`;
  const files = { "broken.ps1": "if (\n", "kept.ps1": `${suppression}${NEGATED}` };
  stage(rootDir, files);
  assertPasses(runHook(rootDir, ...Object.keys(files)));
});

test("an exclusion of the rule holds once it is committed, also without an earlier automation.json", (t) => {
  const { rootDir } = useRepository(t);
  const settings = excluding({ glob: "src/**", rule: RULE, reason: "a captured source" });
  stage(rootDir, { "src/run.ps1": NEGATED, ...settings });
  assert.equal(runHook(rootDir, "src/run.ps1").status, 1);
  commitFiles(rootDir, { "src/run.ps1": SWAPPED });
  stage(rootDir, { "src/run.ps1": NEGATED });
  assertPasses(runHook(rootDir, "src/run.ps1"));
});

test("the commit that adds automation.json cannot bring an exclusion of whole files, as in CI", (t) => {
  const { rootDir } = useRepository(t);
  stage(rootDir, {
    "run.ps1": NEGATED,
    ...excluding({ glob: "*.ps1", reason: "a captured source" }),
  });
  assert.equal(runHook(rootDir, "run.ps1").status, 1);
});

test("the advisory mode and the folders that other tools skip make no difference, as in CI", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, staticAnalysis({ mode: "advisory" }));
  stage(rootDir, { "fixtures/run.ps1": NEGATED });
  assert.equal(runHook(rootDir, "fixtures/run.ps1").status, 1);
});

test("a check that is switched off reads nothing", (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, staticAnalysis({ tools: { psscriptanalyzer: { enabled: false } } }));
  stage(rootDir, { "run.ps1": NEGATED });
  assertPasses(runHook(rootDir, "run.ps1"));
});

test("up to 8 staged files check the 4 formatting rules with real rule names and pass once formatted", (t) => {
  const { rootDir } = useRepository(t);
  const unformatted = "if($ready){\nWrite-Output 'go'\n}\n";
  const formatted = "if ($ready) {\n    Write-Output 'go'\n}\n";
  stage(rootDir, { "src/format.ps1": unformatted });
  const bad = runHook(rootDir, "src/format.ps1");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[PSUseConsistentWhitespace\]/u);
  assert.match(bad.stderr, /\[PSUseConsistentIndentation\]/u);
  assert.equal(fs.readFileSync(path.join(rootDir, "src/format.ps1"), "utf8"), unformatted);
  stage(rootDir, { "src/format.ps1": formatted });
  assertPasses(runHook(rootDir, "src/format.ps1"));
});

test("per-rule automation.json exclusion filters individual formatting rules", (t) => {
  const { rootDir } = useRepository(t);
  const indentOnly = "if ($ready) {\nWrite-Output 'go'\n}\n";
  commitFiles(
    rootDir,
    excluding({
      glob: "src/**",
      rule: "PSUseConsistentIndentation",
      reason: "a captured source",
    }),
  );
  stage(rootDir, { "src/format.ps1": indentOnly });
  assertPasses(runHook(rootDir, "src/format.ps1"));

  stage(rootDir, { "src/format.ps1": "if($ready){\nWrite-Output 'go'\n}\n" });
  const bad = runHook(rootDir, "src/format.ps1");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /\[PSUseConsistentWhitespace\]/u);
  assert.doesNotMatch(bad.stderr, /\[PSUseConsistentIndentation\]/u);
});

test("more than 8 staged files skip pre-commit formatting check while still running custom rules", (t) => {
  const { rootDir } = useRepository(t);
  const unformatted = "if($ready){\nWrite-Output 'go'\n}\n";
  const names = Array.from({ length: 9 }, (_, i) => `src/f${String(i)}.ps1`);
  const files = Object.fromEntries(names.map((name) => [name, unformatted]));
  files[names[0]] = `${unformatted}${NEGATED}`;
  stage(rootDir, files);
  const run = runHook(rootDir, ...names);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /skipping pre-commit formatting for 9 staged files \(limit 8\)/u);
  assert.match(run.stderr, /\[PositiveConditionFirst\]/u);
  assert.doesNotMatch(run.stderr, /\[PSUseConsistent(?:Whitespace|Indentation)\]/u);
});
