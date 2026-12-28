import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseAllDocuments, parseDocument } from "yaml";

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

test("sgconfig.yaml parses and JS/TS boolean literal equality is not banned syntactically", async () => {
  const sgConfigRaw = await readFile(CONFIG, "utf8");
  const sgConfig = parseDocument(sgConfigRaw).toJSON();
  assert.deepEqual(sgConfig, { ruleDirs: ["rules"] });
  assert.equal(existsSync(path.join(HERE, "rules", "no-boolean-literal-equality.yaml")), false);

  const probe = spawnSync(AST_GREP, ["--version"], { encoding: "utf8" });
  assert.equal(
    probe.status,
    0,
    `ast-grep binary must be available for CI tests (${probe.error?.message || probe.stderr})`,
  );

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

for (const [extension, { file, rules, language }] of Object.entries(NEGATED_CONDITION_LANGUAGES)) {
  test(`positive-condition-first reports each marked ${language} line as non-blocking warning and no good example`, async () => {
    const raw = await readFile(path.join(HERE, "rules", file), "utf8");
    for (const doc of parseAllDocuments(raw).map((d) => d.toJSON())) {
      assert.equal(doc.severity, "warning", `${doc.id} should be warning`);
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

test("unbounded-sleep-wait-shell reports each marked loop as an error and no bounded wait", async () => {
  const topic = "unbounded-sleep-wait";
  const bad = await scanFixture("bad", "sh", { topic });
  const expected = markedLines(bad.source, "finding", "unbounded-sleep-wait-shell").sort(byText);
  assert.notEqual(expected.length, 0);
  assert.deepEqual(bad.found, expected);
  assert.ok(bad.parsed.every(({ severity }) => severity === "error"));
  assert.equal(bad.status, 1);

  const good = await scanFixture("good", "sh", { topic });
  assert.deepEqual(good.found, []);
  assert.equal(good.status, 0);
});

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
