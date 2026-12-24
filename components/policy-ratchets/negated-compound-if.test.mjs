import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { DEFAULT_RATCHETS, evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import {
  evaluateNegatedCompoundIf,
  hasNegatedCompoundCondition,
} from "./lib/workflow-scanners.mjs";

const CONTEXT_BUDGET_DIR = path.resolve(import.meta.dirname, "../context-budget");

test("policy-ratchets defaults tighten maxIfOperators to 2 and align context budgets with context-budget SSOT", () => {
  assert.equal(DEFAULT_RATCHETS.maxIfOperators, 2);
  assert.equal(DEFAULT_RATCHETS.banNegatedCompoundIf, "error");

  const budgetPolicy = JSON.parse(
    readFileSync(path.join(CONTEXT_BUDGET_DIR, "policy.json"), "utf8"),
  );
  const budgetSchema = JSON.parse(
    readFileSync(path.join(CONTEXT_BUDGET_DIR, "policy.schema.json"), "utf8"),
  );
  const validate = new Ajv2020({ strict: true }).compile(budgetSchema);
  assert.equal(validate(budgetPolicy), true);

  const byId = new Map(budgetPolicy.budgets.map((entry) => [entry.id, entry]));
  assert.equal(
    DEFAULT_RATCHETS.contextBudgetsKb["AGENTS.md"],
    byId.get("always-loaded-instructions").maxBytes / 1024,
  );
  assert.equal(
    DEFAULT_RATCHETS.contextBudgets["AGENTS.md"].maxLines,
    byId.get("always-loaded-instructions").maxLines,
  );
  assert.equal(DEFAULT_RATCHETS.contextBudgetsKb.prompts, byId.get("ci-prompts").maxBytes / 1024);
  assert.equal(DEFAULT_RATCHETS.contextBudgets.prompts.maxLines, byId.get("ci-prompts").maxLines);
  assert.equal(DEFAULT_RATCHETS.maxWorkflowLines, byId.get("workflows").maxLines);
});

test("hasNegatedCompoundCondition flags negated grouped compounds and negated chains while ignoring quotes and single negations", () => {
  const gha = (body) => `\${{ ${body} }}`;
  const bad = [
    gha("!(a && b)"),
    gha("!(a || b)"),
    gha("!((a && b) || c)"),
    gha("!inputs.skip && !vars.disabled"),
    gha("!cancelled() || !failure()"),
    gha("!cancelled() && !inputs.skip && !vars.disabled"),
    gha("!cancelled() && (!inputs.skip || !vars.disabled)"),
    "!(a == 'x' && b == 'y')",
    "'!(a && b)'",
    `'${gha("!(a || b)")}'`,
    "'!(a == ''x'' && b == ''y'')'",
    '"!(a && b)"',
  ];
  for (const expr of bad) {
    assert.equal(hasNegatedCompoundCondition(expr), true, `expected finding for ${expr}`);
  }

  const good = [
    gha("!cancelled()"),
    gha("!cancelled() && needs.build.result == 'success'"),
    gha("!cancelled() && !contains(needs.changes.outputs.skipped, ',go,')"),
    gha("!inputs.skip && !cancelled()"),
    gha("a != 'x' && b != 'y'"),
    gha("inputs.message == '!(a && b)'"),
    "'inputs.message == ''!(a && b)'''",
    gha("steps.gate.outputs.run == 'true'"),
  ];
  for (const expr of good) {
    assert.equal(hasNegatedCompoundCondition(expr), false, `expected clean pass for ${expr}`);
  }
});

test("evaluateNegatedCompoundIf scans workflows and composite actions, respects mode, and diff-ratchets in auto mode", () => {
  const badWorkflow = {
    path: ".github/workflows/ci.yml",
    content: [
      "jobs:",
      "  build:",
      "    timeout-minutes: 5",
      `    if: \${{ !(inputs.skip && vars.freeze) }}`,
      "    steps:",
      "      - if: >-",
      "          !inputs.dry-run &&",
      "          !inputs.skip",
      "        run: echo ok",
    ].join("\n"),
  };
  const badAction = {
    path: ".github/actions/check/action.yml",
    content: [
      "runs:",
      "  using: composite",
      "  steps:",
      `    - if: \${{ !(a || b) }}`,
      "      run: echo ok",
    ].join("\n"),
  };

  const hits = evaluateNegatedCompoundIf([badWorkflow, badAction]);
  assert.deepEqual(
    hits.map((item) => `${item.file}:${item.line}:${item.rule}`),
    [
      ".github/workflows/ci.yml:4:ban-negated-compound-if",
      ".github/workflows/ci.yml:6:ban-negated-compound-if",
      ".github/actions/check/action.yml:4:ban-negated-compound-if",
    ],
  );
  assert.deepEqual(evaluateNegatedCompoundIf([badWorkflow], "off"), []);

  const legacyWorkflow = {
    path: ".github/workflows/legacy.yml",
    content:
      "jobs:\n  build:\n    timeout-minutes: 5\n    if: a && b && c && d\n    steps:\n      - run: echo ok\n",
  };
  const autoExisting = evaluatePolicyRatchets({
    files: [legacyWorkflow],
    baseFiles: [legacyWorkflow],
    ratchets: { mode: "auto" },
  });
  assert.equal(
    autoExisting.ok,
    true,
    "legacy 3-operator if does not regress under auto diff-ratchet",
  );
  assert.equal(
    autoExisting.advisoryFindings.some((f) => f.rule === "max-if-operators"),
    true,
  );

  const autoNew = evaluatePolicyRatchets({
    files: [legacyWorkflow],
    baseFiles: [
      {
        path: ".github/workflows/legacy.yml",
        content: "jobs:\n  build:\n    timeout-minutes: 5\n    steps:\n      - run: echo ok\n",
      },
    ],
    ratchets: { mode: "auto" },
  });
  assert.equal(
    autoNew.ok,
    false,
    "newly added 3-operator if blocks under tightened maxIfOperators=2",
  );
  assert.equal(
    autoNew.blockingFindings.some((f) => f.rule === "max-if-operators"),
    true,
  );
});

function workflowWith(...conditions) {
  const steps = conditions.map(
    (condition) => `      - if: \${{ ${condition} }}\n        run: echo go`,
  );
  return [
    {
      path: ".github/workflows/ci.yml",
      content: ["jobs:", "  build:", "    timeout-minutes: 5", "    steps:", ...steps].join("\n"),
    },
  ];
}

function workflowWithRawIf(value) {
  const [file] = workflowWith("x");
  return [{ ...file, content: file.content.replace(/if: .*/u, `if: ${value}`) }];
}

test("ban-negated-compound-if: YAML quotes and the expression wrapper do not change a condition's size", () => {
  const blocking = (after, before) =>
    rulesOf(
      evaluatePolicyRatchets({
        files: workflowWithRawIf(after),
        baseFiles: workflowWithRawIf(before),
        mode: "enforcing",
      }).blockingFindings,
    );
  assert.deepEqual(blocking("'!(a && b && c)'", "'!(a && b)'"), ["ban-negated-compound-if"]);
  assert.deepEqual(blocking(`\${{ !(a && b && c) }}`, "'!(a && b && c)'"), []);
});

function rulesOf(findings) {
  return findings.map(({ rule }) => rule);
}

for (const [rule, violation] of [
  ["max-if-operators", "a && b && c && d"],
  ["ban-negated-compound-if", "!(a && b)"],
]) {
  test(`${rule}: enforcing blocks what a change adds and reports what the base already has`, () => {
    const base = workflowWith(violation);
    const compare = (files, options = {}) =>
      evaluatePolicyRatchets({ files, baseFiles: base, mode: "enforcing", ...options });

    const unchanged = compare(base);
    assert.deepEqual(rulesOf(unchanged.blockingFindings), []);
    assert.deepEqual(rulesOf(unchanged.advisoryFindings), [rule]);

    const added = compare(workflowWith(violation, violation));
    assert.deepEqual(rulesOf(added.blockingFindings), [rule]);

    const withoutBase = compare(base, { baseFiles: null });
    assert.deepEqual(rulesOf(withoutBase.blockingFindings), []);
    assert.deepEqual(rulesOf(withoutBase.advisoryFindings), [rule]);

    const advisory = compare(workflowWith(violation, violation), { mode: "advisory" });
    assert.deepEqual(rulesOf(advisory.blockingFindings), []);
  });
}

for (const [rule, before, after] of [
  ["max-if-operators", "a && b && c && d", "a && b && c && d && e"],
  ["ban-negated-compound-if", "!(a && b)", "!(a && b && c)"],
]) {
  test(`${rule}: enforcing blocks a condition that grows`, () => {
    const result = evaluatePolicyRatchets({
      files: workflowWith(after),
      baseFiles: workflowWith(before),
      mode: "enforcing",
    });
    assert.deepEqual(rulesOf(result.blockingFindings), [rule]);
  });
}

for (const [rule, existing, added] of [
  ["max-if-operators", "a && b && c && d", "e && f && g && h && i"],
  ["ban-negated-compound-if", "!(a && b)", "!(c && d)"],
]) {
  test(`${rule}: a condition added above an existing one blocks on its own line`, () => {
    const result = evaluatePolicyRatchets({
      files: workflowWith(added, existing),
      baseFiles: workflowWith(existing),
      mode: "enforcing",
    });
    assert.deepEqual(
      result.blockingFindings.map((finding) => `${finding.rule}:${String(finding.line)}`),
      [`${rule}:5`],
    );
    assert.deepEqual(
      result.advisoryFindings.map((finding) => `${finding.rule}:${String(finding.line)}`),
      [`${rule}:7`],
    );
  });
}

test("ban-if-fromjson: enforcing blocks an old finding, and a new one that replaces a long condition", () => {
  const fromJson = workflowWith("fromJSON(inputs.x).run");
  for (const [mode, baseFiles, expected] of [
    ["enforcing", fromJson, ["ban-if-fromjson"]],
    ["enforcing", workflowWith("a && b && c && d"), ["ban-if-fromjson"]],
    ["auto", workflowWith("a && b && c && d"), ["ban-if-fromjson"]],
    ["auto", fromJson, []],
  ]) {
    const result = evaluatePolicyRatchets({ files: fromJson, baseFiles, ratchets: { mode } });
    assert.deepEqual(rulesOf(result.blockingFindings), expected);
  }
});
