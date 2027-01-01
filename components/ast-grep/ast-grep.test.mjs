import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseAllDocuments } from "yaml";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "..", "..");

function resolveAstGrepBin() {
  const localBin = path.join(ROOT, "node_modules", ".bin", "ast-grep");
  if (existsSync(localBin)) {
    return localBin;
  }
  return "ast-grep";
}

const AST_GREP = resolveAstGrepBin();
const CONFIG = path.join(HERE, "sgconfig.yaml");

const scanFile = (file, ...flags) =>
  spawnSync(AST_GREP, ["scan", "--config", CONFIG, ...flags, file], { encoding: "utf8" });

test("JS/TS boolean literal equality is not banned syntactically", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-boolean-"));
  try {
    const samples = {
      "union.ts":
        "export const off = (v?: boolean) => v === false;\nexport const on = (v: unknown) => v === true;\n",
      "union.tsx":
        "export function Badge({ active }: { active?: boolean }) {\n  return <span>{active === false ? 'off' : 'on'}</span>;\n}\n",
      "json.js": "export const disabled = (cfg) => cfg.enabled === false;\n",
    };
    for (const [name, source] of Object.entries(samples)) {
      const file = path.join(dir, name);
      await writeFile(file, source);
      const run = scanFile(file, "--json=compact");
      assert.equal(run.status, 0, `${name}: ${run.stderr || run.stdout}`);
      assert.deepEqual(JSON.parse(run.stdout), [], name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const NEGATED_CONDITION_LANGUAGES = {
  cs: {
    file: "positive-condition-first-csharp.yaml",
    rules: ["positive-condition-first-csharp"],
    language: "CSharp",
  },
  go: {
    file: "positive-condition-first-go.yaml",
    rules: ["positive-condition-first-go", "positive-condition-first-go-error-check"],
    language: "Go",
  },
  py: {
    file: "positive-condition-first-python.yaml",
    rules: ["positive-condition-first-python"],
    language: "Python",
  },
  sh: {
    file: "positive-condition-first-shell.yaml",
    rules: ["positive-condition-first-shell"],
    language: "Bash",
  },
  lua: {
    file: "positive-condition-first-lua.yaml",
    rules: ["positive-condition-first-lua"],
    language: "Lua",
  },
};
const byText = (left, right) => left.localeCompare(right);
const GO_ERROR_CHECK_RULE = "positive-condition-first-go-error-check";

async function scanFixture(kind, extension, { args = [], topic = "negated-conditions" } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-fixture-"));
  try {
    const source = await readFile(
      path.join(HERE, "fixtures", kind, `${topic}.${extension}.txt`),
      "utf8",
    );
    const file = path.join(dir, `sample.${extension}`);
    await writeFile(file, source);
    const run = spawnSync(
      resolveAstGrepBin(),
      ["scan", "--config", path.join(HERE, "sgconfig.yaml"), "--json=compact", ...args, file],
      { encoding: "utf8" },
    );
    assert.ok([0, 1].includes(run.status), run.stderr);
    const parsed = JSON.parse(run.stdout);
    const found = parsed.map((item) => `${item.range.start.line + 1} ${item.ruleId}`).sort(byText);
    return { source, found, parsed, status: run.status };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function markedLines(source, marker, rule) {
  return source
    .split("\n")
    .flatMap((line, index) => (line.endsWith(` ${marker}`) ? [`${index + 1} ${rule}`] : []));
}

test("every rule declares how the staged hook treats new findings", async () => {
  const dir = path.join(HERE, "rules");
  const files = (await readdir(dir, { recursive: true })).filter((file) => /\.ya?ml$/u.test(file));
  assert.ok(files.length > 0, "Expected YAML rules under rules/");
  for (const file of files) {
    for (const doc of parseAllDocuments(await readFile(path.join(dir, file), "utf8"))) {
      assert.deepEqual(doc.errors, [], file);
      const { id, metadata } = doc.toJSON();
      assert.ok(
        ["report", "new-only"].includes(metadata?.gate),
        `${id}: set metadata.gate to report or new-only in ${file}`,
      );
    }
  }
});

const LIMIT_LANGUAGES = {
  js: "javascript",
  ts: "typescript",
  tsx: "tsx",
  py: "python",
  sh: "shell",
  cs: "csharp",
  go: "go",
};
const LIMIT_TOPIC = "unnamed-limit";

for (const [extension, language] of Object.entries(LIMIT_LANGUAGES)) {
  const rule = `${LIMIT_TOPIC}-${language}`;
  test(`${rule} warns exactly on the marked lines and passes the named examples`, async () => {
    const options = { topic: LIMIT_TOPIC, args: ["--include-metadata"] };
    const bad = await scanFixture("bad", extension, options);
    const expected = markedLines(bad.source, "finding", rule);
    for (const line of markedLines(bad.source, "both", rule)) expected.push(line, line);
    assert.ok(expected.length > 0);
    assert.deepEqual(bad.found, expected.sort(byText));
    assert.equal(bad.status, 0);
    for (const { severity, metadata, message } of bad.parsed) {
      assert.deepEqual([severity, metadata.gate], ["warning", "report"]);
      assert.match(message, /constant.*unit.*Not a fix:/u);
    }
    const good = await scanFixture("good", extension, options);
    assert.deepEqual(good.found, []);
    assert.equal(good.status, 0);
  });
}

const listIgnoredFiles = async (language) => {
  const rule = path.join(HERE, "rules", `${LIMIT_TOPIC}-${language}.yaml`);
  return parseAllDocuments(await readFile(rule, "utf8"))[0].toJSON().ignores;
};

test("the unnamed-limit rules leave out the same files in every language", async () => {
  const [first, ...others] = await Promise.all(
    Object.values(LIMIT_LANGUAGES).map(listIgnoredFiles),
  );
  assert.ok(first.length > 0);
  for (const ignores of others) assert.deepEqual(ignores, first);
});

test("the PowerShell rule for unnamed timeouts leaves out the same folders", async () => {
  const module = path.join(ROOT, "components/psscriptanalyzer/rules/report/UnnamedTimeout.psm1");
  const [, list] = /\$script:SkippedFolders = @\(([^)]*)\)/u.exec(await readFile(module, "utf8"));
  const inPowerShell = [...list.matchAll(/'([^']+)'/gu)].map(([, folder]) => folder);
  const ignores = await listIgnoredFiles("go");
  const inAstGrep = ignores
    .filter((glob) => glob.endsWith("/**"))
    .flatMap((glob) => glob.toLowerCase().slice("**/{".length, -"}/**".length).split(","));
  assert.ok(inAstGrep.length > 0);
  assert.deepEqual(new Set(inPowerShell), new Set(inAstGrep));
});

test("unnamed limits skip test drivers, fixtures, generated and vendored sources", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-scope-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = [];
  for (const extension of Object.keys(LIMIT_LANGUAGES)) {
    const bad = await readFile(path.join(HERE, "fixtures/bad", `${LIMIT_TOPIC}.${extension}.txt`));
    for (const stem of [
      "tests/run",
      "src/run.spec",
      "run.test",
      "test_run",
      "run_test",
      "RunTests",
      "run-test-helpers",
      "fixtures/run",
      "fixture-layout",
      "run-fixture",
      "integration/run",
      "browser-tests/run",
      "scripts/run-browser-driver",
      "scripts/harness-browser",
      "e2e/run",
      "generated/run",
      "run.generated",
      "vendor/run",
      "third_party/run",
    ]) {
      const file = path.join(dir, `${stem}.${extension}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bad);
      files.push(file);
    }
  }
  const generated = path.join(dir, "source.go");
  const driver = path.join(dir, "driver.ts");
  await writeFile(
    generated,
    "// Code generated by a tool. DO NOT EDIT.\npackage src\nfunc f() { wait(2*time.Second) }\n",
  );
  await writeFile(driver, 'page.waitForSelector("#ready", { timeout: 5000 });\n');
  const run = scanFile(
    driver,
    "--json=compact",
    "--filter",
    "^unnamed-limit-",
    ...files,
    generated,
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
});

for (const [extension, { file, rules, language }] of Object.entries(NEGATED_CONDITION_LANGUAGES)) {
  test(`positive-condition-first reports each marked ${language} line as non-blocking warning and no good example`, async () => {
    const raw = await readFile(path.join(HERE, "rules", file), "utf8");
    for (const doc of parseAllDocuments(raw).map((d) => d.toJSON())) {
      assert.equal(doc.severity, "warning", `${doc.id} should be warning`);
      assert.equal(doc.metadata.gate, "report", doc.id);
    }

    const bad = await scanFixture("bad", extension);
    const expected = [
      ...markedLines(bad.source, "finding", rules[0]),
      ...(rules[1] ? markedLines(bad.source, "error-check", rules[1]) : []),
    ].sort(byText);
    assert.ok(expected.length >= rules.length * 3);
    assert.deepEqual(bad.found, expected);
    assert.ok(
      bad.parsed.every((item) => item.severity === "warning"),
      `expected all findings to have warning severity for ${language}`,
    );
    assert.equal(bad.status, 0);

    const good = await scanFixture("good", extension);
    assert.deepEqual(good.found, []);
    assert.equal(good.status, 0);
  });
}

test("turning off the Go error-check rule allows the error case first and nothing else", async () => {
  const { source, found } = await scanFixture("bad", "go", {
    args: [`--off=${GO_ERROR_CHECK_RULE}`],
  });
  assert.deepEqual(
    found,
    markedLines(source, "finding", "positive-condition-first-go").sort(byText),
  );

  const raw = await readFile(path.join(HERE, "rules", "positive-condition-first-go.yaml"), "utf8");
  const rule = parseAllDocuments(raw)
    .map((doc) => doc.toJSON())
    .find((doc) => doc.id === GO_ERROR_CHECK_RULE);
  assert.equal(rule.severity, "warning");
});

const SILENT_CATCH = ["silent-catch", "block as an error and no block that links a source"];
const TAUTOLOGICAL_ASSERT = [
  "tautological-assert",
  "self-comparison as an error and no independent or NaN comparison",
];
const EMPTY_TEST = ["empty-test", "empty test as an error and no real, skipped, or todo test"];
const BROWSER_START = [
  "browser-started-outside-launcher",
  "browser start as an error and no launcher call or other program",
];

test("silent-catch offers no comment without a link as a fix", async () => {
  for (const extension of ["js", "ts", "tsx"]) {
    const { parsed } = await scanFixture("bad", extension, { topic: "silent-catch" });
    for (const { message } of parsed) {
      assert.match(
        message,
        /link that source in the block\..*Not a fix: a comment without such a link/u,
      );
      assert.doesNotMatch(message, /Why:/u);
    }
  }
});

for (const [topic, block] of [
  ["silent-catch", "try {\n  run();\n} catch {}\n"],
  ["browser-started-outside-launcher", "chromium.launch();\n"],
]) {
  test(`${topic} skips a source that a header marks as generated`, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-generated-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const files = await Promise.all(
      ["js", "ts", "tsx"].flatMap((extension) =>
        ["", "// @generated\n"].map(async (header) => {
          const file = path.join(dir, `${header === "" ? "written" : "made"}.${extension}`);
          await writeFile(file, header + block);
          return file;
        }),
      ),
    );
    const run = scanFile(files[0], "--json=compact", "--filter", `^${topic}-`, ...files.slice(1));
    const found = JSON.parse(run.stdout).map(({ file }) => path.basename(file));
    assert.deepEqual(found.sort(), ["written.js", "written.ts", "written.tsx"]);
  });
}

test("the browser-start rules differ only in id and language", async () => {
  const [topic] = BROWSER_START;
  const [first, ...others] = await Promise.all(
    ["js", "ts", "tsx"].map(async (extension) => {
      const file = path.join(HERE, "rules", `${topic}-${LIMIT_LANGUAGES[extension]}.yaml`);
      const { id, language, ...shared } = parseAllDocuments(
        await readFile(file, "utf8"),
      )[0].toJSON();
      assert.equal(id, `${topic}-${language.toLowerCase()}`);
      return shared;
    }),
  );
  for (const shared of others) assert.deepEqual(shared, first);
});

test("the browser-start rules leave out the launcher itself", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-launcher-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = ["libraries/browser-launcher/node", "libraries/other"].flatMap((folder) =>
    ["js", "ts", "tsx"].map((extension) => `${folder}/start.${extension}`),
  );
  for (const file of files) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), "chromium.launch();\n");
  }
  const run = spawnSync(AST_GREP, ["scan", "--config", CONFIG, "--json=compact", ...files], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(
    JSON.parse(run.stdout)
      .map(({ file }) => file)
      .sort(byText),
    ["libraries/other/start.js", "libraries/other/start.ts", "libraries/other/start.tsx"],
  );
});

test("tautological-assert and empty-test skip generated sources and clear under their stated fixes", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-anti-tautology-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const generated = path.join(dir, "made.ts");
  await writeFile(generated, '// @generated\ntest("x", () => {});\nassert.equal(a, a);\n');
  const genRun = scanFile(
    generated,
    "--json=compact",
    "--filter",
    "^(tautological-assert|empty-test)-",
  );
  assert.equal(genRun.status, 0, genRun.stderr);
  assert.deepEqual(JSON.parse(genRun.stdout), []);

  const target = path.join(dir, "sample.ts");
  await writeFile(target, 'test("empty", () => {});\nassert.strictEqual(actual, actual);\n');
  const badRun = scanFile(
    target,
    "--json=compact",
    "--filter",
    "^(tautological-assert|empty-test)-",
  );
  assert.deepEqual(
    JSON.parse(badRun.stdout)
      .map(({ ruleId }) => ruleId)
      .sort(byText),
    ["empty-test-typescript", "tautological-assert-typescript"],
  );

  await writeFile(target, 'test.todo("empty");\nassert.strictEqual(actual, expected);\n');
  const fixedRun = scanFile(
    target,
    "--json=compact",
    "--filter",
    "^(tautological-assert|empty-test)-",
  );
  assert.equal(fixedRun.status, 0, fixedRun.stderr);
  assert.deepEqual(JSON.parse(fixedRun.stdout), []);
});

for (const [topic, subject, extension = "sh"] of [
  ["unbounded-sleep-wait", "loop as an error and no bounded wait"],
  ["unwaitable-substitution-wait", "wait as an error and no wait for a background job"],
  ["hidden-listing-failure", "listing as an error and no listing with a checked status"],
  [...SILENT_CATCH, "js"],
  [...SILENT_CATCH, "ts"],
  [...SILENT_CATCH, "tsx"],
  [...TAUTOLOGICAL_ASSERT, "js"],
  [...TAUTOLOGICAL_ASSERT, "ts"],
  [...TAUTOLOGICAL_ASSERT, "tsx"],
  [...TAUTOLOGICAL_ASSERT, "py"],
  [...TAUTOLOGICAL_ASSERT, "go"],
  [...TAUTOLOGICAL_ASSERT, "cs"],
  [...EMPTY_TEST, "js"],
  [...EMPTY_TEST, "ts"],
  [...EMPTY_TEST, "tsx"],
  [...BROWSER_START, "js"],
  [...BROWSER_START, "ts"],
  [...BROWSER_START, "tsx"],
]) {
  const rule = `${topic}-${LIMIT_LANGUAGES[extension]}`;
  test(`${rule} reports each marked ${subject}`, async () => {
    const bad = await scanFixture("bad", extension, { topic, args: ["--include-metadata"] });
    const expected = markedLines(bad.source, "finding", rule).sort(byText);
    assert.notEqual(expected.length, 0);
    assert.deepEqual(bad.found, expected);
    assert.ok(
      bad.parsed.every(
        ({ severity, metadata }) => severity === "error" && metadata.gate === "new-only",
      ),
    );
    assert.equal(bad.status, 1);

    const good = await scanFixture("good", extension, { topic });
    assert.deepEqual(good.found, []);
    assert.equal(good.status, 0);
  });
}

const WAIT_LIMIT_MS = 5_000;
const EXPIRED = "deadline passed\n";
const WAITS = {
  while: { unbounded: "while ! ready", expires: "&& ((SECONDS < deadline))" },
  until: { unbounded: "until ready", expires: "|| ((SECONDS >= deadline))" },
};
const toLoop = (condition) => `${condition}; do sleep 0.05; done\n`;

function waitForNothing(condition, timeout) {
  const program = `ready() { false; }\ndeadline=$((SECONDS + 1))\n${toLoop(condition)}((SECONDS >= deadline)) && echo "deadline passed"\n`;
  return spawnSync("bash", ["-c", program], { encoding: "utf8", timeout });
}

for (const [kind, { unbounded, expires }] of Object.entries(WAITS)) {
  test(`the ${kind} remedy of unbounded-sleep-wait-shell clears its finding and ends the wait in Bash`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-remedy-"));
    const scanLoop = async (condition) => {
      const file = path.join(dir, "wait.sh");
      await writeFile(file, toLoop(condition));
      return JSON.parse(scanFile(file, "--json=compact").stdout);
    };
    try {
      const [finding, ...others] = await scanLoop(unbounded);
      assert.deepEqual([finding.ruleId, others], ["unbounded-sleep-wait-shell", []]);
      assert.ok(finding.message.includes(`\`${expires}\``), finding.message);
      assert.deepEqual(await scanLoop(`${unbounded} ${expires}`), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const { status, stdout } = waitForNothing(`${unbounded} ${expires}`, WAIT_LIMIT_MS);
    assert.deepEqual([status, stdout], [0, EXPIRED]);
  });
}

test("the until remedy in a while loop never ends in Bash", () => {
  const { error } = waitForNothing(`${WAITS.while.unbounded} ${WAITS.until.expires}`, 2_000);
  assert.equal(error?.code, "ETIMEDOUT");
});

test("the positive-condition-first rules report nothing in TypeScript or JavaScript", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-no-effect-"));
  try {
    const source =
      "export const label = (ready) => {\n  if (!ready) {\n    return 1;\n  } else {\n    return 2;\n  }\n};\n";
    const files = ["ts", "tsx", "js"].map((extension) => path.join(dir, `sample.${extension}`));
    await Promise.all(files.map((file) => writeFile(file, source)));
    const run = spawnSync(
      resolveAstGrepBin(),
      ["scan", "--config", path.join(HERE, "sgconfig.yaml"), "--json=compact", ...files],
      { encoding: "utf8" },
    );
    assert.deepEqual(JSON.parse(run.stdout), []);
    assert.equal(run.status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const BANNED_COMMAND_FILES = {
  sh: ["scripts/sample.sh", ".github/scripts/lib/sample.sh"],
  yml: [
    ".github/workflows/sample.yml",
    ".github/workflows/sample.yaml",
    ".github/actions/sample/action.yml",
    ".github/actions/group/sample/action.yaml",
  ],
};

async function scanCommands(t, kind, extension, rel) {
  const fixture = path.join(HERE, "fixtures", kind, `banned-commands.${extension}.txt`);
  const source = await readFile(fixture, "utf8");
  const dir = await mkdtemp(path.join(tmpdir(), "ast-grep-commands-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), source);
  const run = spawnSync(AST_GREP, ["scan", "--config", CONFIG, "--json=compact", rel], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.ok([0, 1].includes(run.status), run.stderr);
  const found = JSON.parse(run.stdout).map(
    ({ range, ruleId, text }) => `${range.start.line + text.split("\n").length} ${ruleId}`,
  );
  return { source, found: found.sort(byText) };
}

for (const [extension, files] of Object.entries(BANNED_COMMAND_FILES)) {
  for (const file of files) {
    test(`the banned commands are found on each marked line of ${file}`, async (t) => {
      const { source, found } = await scanCommands(t, "bad", extension, file);
      const expected = source.split("\n").flatMap((line, index) => {
        const [, rule] = / # ([a-z-]+)$/u.exec(line) ?? [];
        return rule ? [`${index + 1} ${rule}`] : [];
      });
      assert.ok(expected.length > 0);
      assert.deepEqual(found, expected.sort(byText));
      assert.deepEqual((await scanCommands(t, "good", extension, file)).found, []);
    });
  }
}

test("the banned commands are left alone outside automation, and most also in its tests", async (t) => {
  const rulesIn = async (rel) =>
    new Set((await scanCommands(t, "bad", "sh", rel)).found.map((entry) => entry.split(" ")[1]));
  assert.deepEqual(await rulesIn("tools/sample.sh"), new Set());
  assert.deepEqual(
    await rulesIn("scripts/tests/sample.sh"),
    new Set(["raw-git-push-force", "adhoc-gh-label-create", "issue-title-bracket-prefix"]),
  );
});
