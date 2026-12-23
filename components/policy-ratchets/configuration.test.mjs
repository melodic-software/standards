import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { DEFAULT_RATCHETS, runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { findOverrideProblems } from "./lib/defaults.mjs";
import {
  automation,
  commitFiles,
  functionOf,
  git,
  usePullRequest,
  useRepository,
} from "./test-repository.mjs";

const CLI_PATH = path.join(import.meta.dirname, "check-policy-ratchets.mjs");
const OVERRIDES_SCHEMA = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "ratchet-overrides.schema.json"), "utf8"),
);
const SAMPLE = "src/a.js";
const OVER_SHARED_LIMIT = functionOf(DEFAULT_RATCHETS.maxParams + 1);
const EXPLICIT_CONFIG = "ci/automation.json";
const PROBED_CONFIG = ".github/automation.json";

function commitConfig(rootDir, checks) {
  commitFiles(rootDir, { "automation.json": JSON.stringify({ checks }) });
}

function rulesOf(findings) {
  return findings.map((finding) => finding.rule);
}

function configurationErrorOf(options) {
  let message = "";
  assert.throws(
    () => runPolicyRatchets(options),
    (error) => {
      message = error.message;
      return error.name === "ConfigurationError";
    },
  );
  assert.match(message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
  return message;
}

const INVALID_MODES = [
  { key: "checks.ratchets.mode", value: "enforce", checks: { ratchets: { mode: "enforce" } } },
  { key: "checks.ratchets.mode", value: true, checks: { ratchets: { mode: true } } },
  { key: "checks.ratchets.mode", value: null, checks: { ratchets: { mode: null } } },
  {
    key: "checks.runChecks.policyRatchetsMode",
    value: "strict",
    checks: { runChecks: { policyRatchetsMode: "strict" }, ratchets: { mode: "enforcing" } },
  },
];

for (const { key, value, checks } of INVALID_MODES) {
  test(`${key} ${JSON.stringify(value)} is an error until the key is deleted`, (t) => {
    const { rootDir } = useRepository(t);
    commitConfig(rootDir, checks);
    const message = configurationErrorOf({ rootDir });
    assert.ok(message.startsWith(`automation.json: ${key} is ${JSON.stringify(value)}.`), message);

    git(rootDir, "checkout", "-q", "-b", "repair");
    commitConfig(rootDir, { ratchets: {} });
    const repaired = runPolicyRatchets({ rootDir, baseRef: "main" });
    assert.equal(repaired.ok, true);
    assert.equal(repaired.mode, "enforcing");
    assert.ok(repaired.configWarning.includes(key), repaired.configWarning);
  });
}

for (const baseRef of ["trunk", "origin/trunk"]) {
  test(`the stated fetch makes ${baseRef} resolve in a single-branch clone`, (t) => {
    const { parent, rootDir } = useRepository(t);
    commitConfig(rootDir, {});
    git(rootDir, "branch", "trunk");
    const clone = path.join(parent, "clone");
    git(parent, "clone", "-q", "--single-branch", "--branch", "main", rootDir, clone);

    const message = configurationErrorOf({ rootDir: clone, baseRef });
    const command = /Fix: run git (fetch \S+ \S+), then run again\./u.exec(message);
    git(clone, ...command[1].split(" "));
    assert.equal(runPolicyRatchets({ rootDir: clone, baseRef }).ok, true);
  });
}

const INVALID_CONFIGS = [
  { text: "{ not json", problem: "automation.json is not valid JSON" },
  { text: "[]", problem: "automation.json: the document is not an object" },
  { text: '{"checks":[]}', problem: "automation.json: checks is not an object" },
  {
    text: '{"checks":{"runChecks":"all"}}',
    problem: "automation.json: checks.runChecks is not an object",
  },
  {
    text: '{"checks":{"ratchets":null}}',
    problem: "automation.json: checks.ratchets is null, not an object",
  },
  {
    text: automation({ maxParam: 3 }),
    problem: "automation.json: checks.ratchets.maxParam is not a known setting",
  },
  {
    text: automation({ maxParams: "3" }),
    problem: 'automation.json: checks.ratchets.maxParams is "3", not an integer from 1 to 12',
  },
  {
    text: automation({ cantFailTests: "none" }),
    problem:
      'automation.json: checks.ratchets.cantFailTests is "none", not one of "off", "warn", "error", true, false',
  },
  {
    text: automation({ contextBudgets: { "AGENTS.md": { maxLine: 3 } } }),
    problem:
      "automation.json: checks.ratchets.contextBudgets.AGENTS.md.maxLine is not a known setting",
  },
  {
    text: automation({ bidiUnicodeExclude: ["a", "a"], maxInlineRunLines: 0 }),
    problem:
      'automation.json: checks.ratchets.bidiUnicodeExclude[1] repeats "a"; checks.ratchets.maxInlineRunLines is 0, not an integer from 1 to 200',
  },
];

for (const { text, problem } of INVALID_CONFIGS) {
  test(`${text} is an error that names the problem`, (t) => {
    const { rootDir } = useRepository(t);
    commitFiles(rootDir, { "automation.json": text });
    const message = configurationErrorOf({ rootDir });
    assert.ok(message.startsWith(problem), message);

    commitFiles(rootDir, { "automation.json": "{}" });
    assert.equal(runPolicyRatchets({ rootDir }).ok, true);
  });

  test(`a base with ${text} enforces the shared defaults and warns`, (t) => {
    const rootDir = usePullRequest(t, {
      base: { "automation.json": text },
      head: { "automation.json": automation({ maxParams: 9 }), [SAMPLE]: OVER_SHARED_LIMIT },
    });
    const result = runPolicyRatchets({ rootDir, baseRef: "main" });
    assert.deepEqual(rulesOf(result.blockingFindings), ["max-params"]);
    assert.equal(
      result.configSource,
      "refs/remotes/origin/main:automation.json (invalid; shipped defaults)",
    );
    assert.ok(result.configWarning.includes(problem), result.configWarning);
  });
}

test("settings are accepted exactly when the published schema accepts them", () => {
  const validate = new Ajv2020({ strict: true }).compile(OVERRIDES_SCHEMA);
  const values = [
    ...[null, true, false, -1, 0, 1, 2.5, 12, 13, 50, 51, 200, 201, 512, 513, 2000, 2001],
    ...["", "off", "warn", "error", "auto", "advisory", "bogus"],
    ...[[], ["a"], ["a", "b"], ["a", "a"], [""], [1]],
    ...[{}, { a: 1 }, { a: 0 }, { a: 1.5 }, { a: {} }, { a: { maxBytes: 1, maxLines: 1 } }],
    ...[{ a: { maxBytes: 0 } }, { a: { other: 1 } }, { a: null }],
    ...[{ ".github/workflows/a.yml": 1 }, { ".github/workflows/a.yml": 51 }],
  ];
  const keys = [...Object.keys(OVERRIDES_SCHEMA.properties), "unknown", "constructor"];
  const disagreements = keys
    .flatMap((key) => values.map((value) => ({ [key]: value })))
    .filter(
      (overrides) => validate(overrides) !== (findOverrideProblems(overrides, "").length === 0),
    );
  assert.deepEqual(disagreements, []);
});

for (const configPath of ["/abs.json", "..\\x.json", "a/../../x.json", ".", "custom/"]) {
  test(`config path ${configPath} is rejected`, (t) => {
    const { rootDir } = useRepository(t);
    commitConfig(rootDir, {});
    assert.ok(
      configurationErrorOf({ rootDir, configPath }).startsWith(`config path ${configPath} `),
    );
  });
}

for (const configPath of [
  "./ci/automation.json",
  "ci//automation.json",
  ".\\ci\\automation.json",
]) {
  test(`config path ${configPath} is read at the base revision`, (t) => {
    const rootDir = usePullRequest(t, {
      base: { [EXPLICIT_CONFIG]: automation({ maxParams: 2 }) },
      head: { [EXPLICIT_CONFIG]: automation({ maxParams: 9 }), [SAMPLE]: functionOf(3) },
    });
    const result = runPolicyRatchets({ rootDir, baseRef: "main", configPath });
    assert.equal(result.configSource, `refs/remotes/origin/main:${EXPLICIT_CONFIG}`);
    assert.deepEqual(rulesOf(result.blockingFindings), ["max-params"]);
  });
}

const LOOSE = automation({ maxParams: 9 });

for (const { title, base, head, removed = [], baseRef = "main" } of [
  { title: "without a base ref", base: {}, head: { [PROBED_CONFIG]: LOOSE }, baseRef: "" },
  { title: "in base and head", base: { [PROBED_CONFIG]: LOOSE }, head: {} },
  {
    title: "in the base only",
    base: { [PROBED_CONFIG]: LOOSE },
    head: { [EXPLICIT_CONFIG]: LOOSE },
  },
  {
    title: "in the head only",
    base: { [EXPLICIT_CONFIG]: LOOSE },
    head: { [PROBED_CONFIG]: LOOSE },
    removed: [EXPLICIT_CONFIG],
  },
]) {
  test(`a config that replaces the named one ${title} cannot loosen the shared defaults`, (t) => {
    const rootDir = usePullRequest(t, { base, head: { ...head, [SAMPLE]: OVER_SHARED_LIMIT } });
    for (const file of removed) git(rootDir, "rm", "-q", file);
    const result = runPolicyRatchets({ rootDir, baseRef, configPath: EXPLICIT_CONFIG });
    assert.deepEqual(rulesOf(result.blockingFindings), ["max-params"]);
  });
}

test("a config found by the default probe keeps its own limits", (t) => {
  const rootDir = usePullRequest(t, {
    base: { [PROBED_CONFIG]: LOOSE },
    head: { [SAMPLE]: OVER_SHARED_LIMIT },
  });
  for (const configPath of ["", "automation.json"]) {
    const result = runPolicyRatchets({ rootDir, baseRef: "main", configPath });
    assert.equal(result.ok, true);
    assert.equal(result.configSource, `refs/remotes/origin/main:${PROBED_CONFIG}`);
  }
});

test("a base without a config holds the head to the shared defaults", (t) => {
  const rootDir = usePullRequest(t, {
    base: {},
    head: { "automation.json": LOOSE, [SAMPLE]: OVER_SHARED_LIMIT },
  });
  const result = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(rulesOf(result.blockingFindings), ["max-params"]);
  assert.equal(result.configSource, "refs/remotes/origin/main (no config file; shipped defaults)");
});

test("the shared-defaults floor takes the base mode", (t) => {
  const looseAdvisory = automation({ maxParams: 9, mode: "advisory" });
  const evaluate = (baseConfig) => {
    const rootDir = usePullRequest(t, {
      base: { [PROBED_CONFIG]: baseConfig },
      head: { [PROBED_CONFIG]: looseAdvisory, [SAMPLE]: OVER_SHARED_LIMIT },
    });
    return runPolicyRatchets({ rootDir, baseRef: "main", configPath: EXPLICIT_CONFIG });
  };
  const underAdvisoryBase = evaluate(looseAdvisory);
  assert.equal(underAdvisoryBase.ok, true);
  assert.deepEqual(rulesOf(underAdvisoryBase.advisoryFindings), ["max-params"]);
  assert.deepEqual(rulesOf(evaluate(LOOSE).blockingFindings), ["max-params"]);
});

const ADVISORY_CONFIGS = [
  automation({ maxParams: 3, mode: "advisory" }),
  automation({ maxParams: 3, mode: "enforcing" }, { policyRatchetsMode: "advisory" }),
];

for (const advisory of ADVISORY_CONFIGS) {
  test(`${advisory} is advisory from the base and loosens nothing from the head`, (t) => {
    const change = { [SAMPLE]: functionOf(4) };
    const fromBase = usePullRequest(t, { base: { "automation.json": advisory }, head: change });
    const baseResult = runPolicyRatchets({ rootDir: fromBase, baseRef: "main" });
    assert.equal(baseResult.ok, true);
    assert.deepEqual(rulesOf(baseResult.advisoryFindings), ["max-params"]);

    const fromHead = usePullRequest(t, {
      base: { "automation.json": automation({ maxParams: 3 }) },
      head: { "automation.json": advisory, ...change },
    });
    const headResult = runPolicyRatchets({ rootDir: fromHead, baseRef: "main" });
    assert.deepEqual(rulesOf(headResult.blockingFindings), ["max-params"]);
  });
}

test("a head that sets enforcing blocks what the base mode leaves advisory", (t) => {
  const rootDir = usePullRequest(t, {
    base: {
      "automation.json": automation({ maxParams: 3, mode: "auto" }),
      [SAMPLE]: functionOf(4),
    },
    head: { "automation.json": automation({ maxParams: 3, mode: "enforcing" }) },
  });
  const result = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.equal(result.mode, "enforcing");
  assert.deepEqual(rulesOf(result.blockingFindings), ["max-params"]);
});

test("--json reports every field that a caller needs for its outputs and summary", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "automation.json": "{ not json" },
    head: { "automation.json": "{}", [SAMPLE]: OVER_SHARED_LIMIT },
  });
  const run = spawnSync(
    process.execPath,
    [CLI_PATH, "--root", rootDir, "--base-ref", "main", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 1, run.stderr);
  const { blockingFindings, configWarning, mutationReport, ...rest } = JSON.parse(run.stdout);
  assert.deepEqual(rulesOf(blockingFindings), ["max-params"]);
  assert.match(configWarning, /not valid JSON/u);
  assert.equal(mutationReport.survived, 0);
  assert.deepEqual(rest, {
    ok: false,
    mode: "enforcing",
    advisoryFindings: [],
    configSource: "refs/remotes/origin/main:automation.json (invalid; shipped defaults)",
    filesScanned: 2,
  });
});
