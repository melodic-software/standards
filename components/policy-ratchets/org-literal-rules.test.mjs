import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_POLICY_PATH } from "../literal-ban-policy/lib/exceptions.mjs";
import trustedActors from "../trusted-actors/trusted-actors.json" with { type: "json" };
import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { DEFAULT_RATCHETS, evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { collectOrgLiteralPairs } from "./lib/org-literal-rules.mjs";
import { automation, usePullRequest } from "./test-repository.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const FORM = ".github/ISSUE_TEMPLATE/task.yml";
const MARKDOWN_TEMPLATE = ".github/ISSUE_TEMPLATE/task.md";
const SCRIPT = "scripts/sample.sh";
const [KNOWN_ACCOUNT, OTHER_ACCOUNT] = trustedActors.actors;

const step = (line) => ({
  path: WORKFLOW,
  content: `jobs:\n  build:\n    timeout-minutes: 5\n    steps:\n      - ${line}\n`,
});
const runsOn = (label) => ({
  path: WORKFLOW,
  content: `jobs:\n  build:\n    runs-on: ${label}\n    timeout-minutes: 5\n`,
});

const ALIAS_SCRIPT = { path: SCRIPT, content: 'seal "$SCAN_SEAL_PUBLIC_KEY"\n' };

const REMEDIES = {
  "switch-numeric-boolean": [
    step('run: test "$LANES_ENABLED" = 1'),
    step('run: test "$LANES_ENABLED" = true'),
  ],
  "workflow-shell-sleep": [step("run: sleep 30"), step("run: bash scripts/wait-for-deploy.sh")],
  "issue-form-run-implement": [
    { path: FORM, content: "labels:\n  - run:implement\n" },
    { path: FORM, content: "labels: []\n" },
  ],
  "issue-empty-sentinel": [
    { path: FORM, content: "placeholder: _No response_\n" },
    { path: FORM, content: "placeholder: The command and its output\n" },
  ],
  "actions-lock-narrow": [
    step("run: gh actions-lock --no-interactive"),
    step("run: gh actions-lock --no-narrow --no-interactive"),
  ],
  "actions-cache-downgrade": [step("uses: actions/cache@v5"), step("uses: actions/cache@v6")],
  "single-value-eval-run-label": [
    step("if: github.event.label.name == 'eval: run'"),
    step("if: github.event_name == 'workflow_dispatch'"),
  ],
  "floating-runner-latest": [runsOn("ubuntu-latest"), runsOn("ubuntu-24.04")],
  "internal-version-qualifier": [
    { path: ".github/scripts/report-v2.sh", content: "echo report\n" },
    { path: ".github/scripts/report.sh", content: "echo report\n" },
  ],
  "org-var-vendor-leak": [
    step("if: vars.CLAUDE_LANES_ENABLED == 'true'"),
    step("if: vars.AUTOMATION_LANES_ENABLED == 'true'"),
  ],
  "legacy-switch-alias": [
    { path: SCRIPT, content: 'seal "$SCAN_SEAL_PUBLIC_KEY"\n' },
    { path: SCRIPT, content: 'seal "$LANE_TRANSCRIPT_PUBLIC_KEY"\n' },
  ],
  "switch-inverted-polarity": [
    step("if: vars.AUTOMATION_LANES_ENABLED != 'false'"),
    step("if: vars.AUTOMATION_LANES_ENABLED == 'true'"),
  ],
  "legacy-artifact-branch-ref": [
    { path: SCRIPT, content: 'git switch --orphan "dossier/pr-42"\n' },
    { path: SCRIPT, content: "gh issue artifact upload 42 report.md\n" },
  ],
  "rm-command-substitution": [
    { path: SCRIPT, content: "rm -rf $(cat paths.txt)\n" },
    { path: SCRIPT, content: 'rm -rf "$scratch_dir"\n' },
  ],
  "remote-script-pipe-powershell": [
    { path: "scripts/setup.ps1", content: "irm https://example.com/a.ps1 | iex\n" },
    { path: "scripts/setup.ps1", content: "Install-PSResource -RequiredResourceFile pins.psd1\n" },
  ],
  "playwright-wait-for-timeout": [
    { path: "tests/app.spec.ts", content: "await page.waitForTimeout(500);\n" },
    { path: "tests/app.spec.ts", content: 'await expect(page.getByRole("main")).toBeVisible();\n' },
  ],
  "hardcoded-tmp-shell-write": [
    { path: SCRIPT, content: "echo ok > /tmp/out.log\n" },
    { path: SCRIPT, content: 'tmp="$(mktemp)" && echo ok > "$tmp"\n' },
  ],
  "biome-schema-version": [
    {
      path: "biome.json",
      content: '{ "$schema": "https://biomejs.dev/schemas/2.6.11/schema.json" }\n',
    },
    {
      path: "biome.json",
      content: '{ "$schema": "https://biomejs.dev/schemas/latest/schema.json" }\n',
    },
  ],
};

const evaluate = (file, settings = {}) => evaluatePolicyRatchets({ files: [file], ...settings });
const blockedRules = (result) => result.blockingFindings.map(({ rule }) => rule);

for (const [rule, [violation, fixed]] of Object.entries(REMEDIES)) {
  test(`${rule} blocks, and following its message clears it`, () => {
    const { blockingFindings } = evaluate(violation);
    assert.deepEqual(
      blockingFindings.map((finding) => finding.rule),
      [rule],
    );
    assert.equal(blockingFindings[0].file, violation.path);
    assert.match(blockingFindings[0].message, /\. Fix: \S.*\. Not a fix: \S.*\.$/u);
    assert.deepEqual(blockedRules(evaluate(fixed)), []);
  });
}

test("a banned literal in test data blocks, and one in a folder of others does not", (t) => {
  const testData = ["scripts/fixtures/alias.sh", "scripts/testdata/alias.sh"];
  const rootDir = usePullRequest(t, {
    base: { "README.md": "# Sample\n" },
    head: Object.fromEntries(
      [...testData, "scripts/vendor/alias.sh"].map((file) => [file, ALIAS_SCRIPT.content]),
    ),
  });
  const { blockingFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(
    blockingFindings.map(({ rule, file }) => [rule, file]),
    testData.map((file) => ["legacy-switch-alias", file]),
  );
});

test("auto mode reports an old literal in a fixture without blocking", (t) => {
  const file = "scripts/fixtures/alias.sh";
  const rootDir = usePullRequest(t, {
    base: { [file]: ALIAS_SCRIPT.content, "automation.json": automation({ mode: "auto" }) },
    head: { [file]: `${ALIAS_SCRIPT.content}true\n` },
  });
  const { blockingFindings, advisoryFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(blockingFindings, []);
  assert.deepEqual(
    advisoryFindings.map((finding) => [finding.rule, finding.file]),
    [["legacy-switch-alias", file]],
  );
});

test("every rule of the literal-ban policy has a tested remedy", () => {
  const { rules } = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
  assert.deepEqual(
    rules.map(({ id }) => id),
    Object.keys(REMEDIES),
  );
});

test("disabled literal rules preserve missing and empty bases", () => {
  const ratchets = { ...DEFAULT_RATCHETS, bannedLiterals: "off" };
  for (const baseFiles of [null, [ALIAS_SCRIPT]]) {
    const sources = { files: [ALIAS_SCRIPT], baseFiles, fixtureFiles: [], baseFixtureFiles: [] };
    const pairs = collectOrgLiteralPairs(sources, ratchets);
    assert.deepEqual(
      pairs,
      Object.keys(REMEDIES).map(() => [[], baseFiles && []]),
    );
  }
});

const ACTION = ".github/actions/sample/action.yaml";
const EVASIVE_SPELLINGS = {
  "floating-runner-latest": [
    runsOn("[ubuntu-latest]"),
    runsOn("[self-hosted, 'macos-latest']"),
    runsOn("\n      - ubuntu-latest"),
    runsOn(`\${{ inputs.runner || 'ubuntu-latest' }}`),
    { path: WORKFLOW, content: "        os: [windows-2025, windows-latest]\n" },
    { path: WORKFLOW, content: "          - os: windows-latest\n" },
  ],
  "actions-cache-downgrade": [{ path: ACTION, content: "    - uses: actions/cache@v4\n" }],
  "actions-lock-narrow": [{ path: ACTION, content: "      run: gh actions-lock\n" }],
};

test("another spelling of a banned literal is the same finding", () => {
  for (const [rule, files] of Object.entries(EVASIVE_SPELLINGS)) {
    for (const file of files) assert.deepEqual(blockedRules(evaluate(file)), [rule], file.content);
  }
});

test("text that only looks like a banned literal is no finding", () => {
  for (const content of [
    "gh actions-lock \\\n  --no-narrow \\\n  --no-interactive\n",
    "CGO_ENABLED=0 go build ./...\n",
    "/*\n * SCAN_SEAL_PUBLIC_KEY is not allowed\n */\n",
  ]) {
    assert.deepEqual(blockedRules(evaluate({ path: SCRIPT, content })), [], content);
  }
});

test("a finding in a continued command names the line that holds it", () => {
  const linesOf = (content) =>
    evaluate({ path: SCRIPT, content }).blockingFindings.map(({ line }) => line);
  assert.deepEqual(linesOf("true\ngh \\\n  actions-lock\n"), [2]);
  assert.deepEqual(linesOf("true && \\\n  gh actions-lock\n"), [2]);
  assert.deepEqual(linesOf("# note \\\ngh actions-lock\n"), [2]);
});

test("a finding on a CRLF line is reported", () => {
  assert.deepEqual(
    blockedRules(evaluate({ path: FORM, content: "labels:\r\n  - run:implement\r\n" })),
    ["issue-form-run-implement"],
  );
});

test("no spelling of the labels of an issue template orders a build", () => {
  for (const content of [
    "labels: run:implement\n",
    "labels: bug, run:implement\n",
    'labels: "bug, run:implement"\n',
    "labels: ['run:implement']\n",
    'labels: ["provenance: bot", "run:implement"]\n',
    "labels: [run:implement, bug]\n",
    "labels: [\n  run:implement,\n]\n",
    'labels:\n  - "run:implement"\n',
    "labels:\n  - Run:Implement\n",
    "labels:\n  - run:implement # note\n",
  ]) {
    for (const path of [FORM, MARKDOWN_TEMPLATE]) {
      assert.deepEqual(
        blockedRules(evaluate({ path, content })),
        ["issue-form-run-implement"],
        `${path}: ${content}`,
      );
    }
  }
});

test("an issue template may use other labels and name the label in a sentence", () => {
  for (const content of [
    "labels: bug\n",
    "labels:\n  - run:implement-later\n",
    "description: Sets run:implement\n",
    "description: In a list, run:implement\n",
    "A trusted person sets the label `run:implement`.\n",
  ]) {
    assert.deepEqual(blockedRules(evaluate({ path: MARKDOWN_TEMPLATE, content })), [], content);
  }
});

const REASON = "false-positive: a sample: https://example.com/evidence";

test("bannedLiterals can warn or be off", () => {
  const { ok, blockingFindings, advisoryFindings } = evaluate(ALIAS_SCRIPT, {
    ratchets: { bannedLiterals: "warn" },
  });
  assert.deepEqual([ok, blockingFindings], [true, []]);
  assert.deepEqual(
    advisoryFindings.map(({ rule, severity }) => [rule, severity]),
    [["legacy-switch-alias", "warning"]],
  );
  const off = evaluate(ALIAS_SCRIPT, { ratchets: { bannedLiterals: false } });
  assert.deepEqual([off.blockingFindings, off.advisoryFindings], [[], []]);
});

test("an exception covers one rule in one path", () => {
  const exempt = (rule, path) => ({
    ratchets: { bannedLiteralExceptions: { [rule]: { [path]: REASON } } },
  });
  const hit = ["legacy-switch-alias"];
  assert.deepEqual(blockedRules(evaluate(ALIAS_SCRIPT, exempt(hit[0], SCRIPT))), []);
  assert.deepEqual(blockedRules(evaluate(ALIAS_SCRIPT, exempt(hit[0], "scripts/b.sh"))), hit);
  assert.deepEqual(
    blockedRules(evaluate(ALIAS_SCRIPT, exempt("actions-lock-narrow", SCRIPT))),
    hit,
  );
});

test("a batch preserves policy, file and line order after path exceptions", () => {
  const content = `gh actions-lock\n${ALIAS_SCRIPT.content.repeat(2)}`;
  const fixture = "scripts/fixtures/a.sh";
  const script = { path: SCRIPT.replace("/", "\\"), content };
  const { blockingFindings } = evaluate(script, {
    fixtureFiles: [{ path: fixture, content }],
    ratchets: { bannedLiteralExceptions: { "actions-lock-narrow": { [SCRIPT]: REASON } } },
  });
  assert.deepEqual(
    blockingFindings.map(({ rule, file, line }) => [rule, file, line]),
    [
      ["actions-lock-narrow", fixture, 1],
      ["legacy-switch-alias", SCRIPT, 2],
      ["legacy-switch-alias", SCRIPT, 3],
      ["legacy-switch-alias", fixture, 2],
      ["legacy-switch-alias", fixture, 3],
    ],
  );
});

test("a pull request cannot except its own finding", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "automation.json": automation({}) },
    head: {
      "automation.json": automation({
        bannedLiteralExceptions: { "legacy-switch-alias": { [SCRIPT]: REASON } },
      }),
      [SCRIPT]: ALIAS_SCRIPT.content,
    },
  });
  assert.deepEqual(blockedRules(runPolicyRatchets({ rootDir, baseRef: "main" })), [
    "legacy-switch-alias",
  ]);
  assert.deepEqual(blockedRules(runPolicyRatchets({ rootDir })), []);
});

for (const [name, rule, reason, problem] of [
  ["an empty reason", "legacy-switch-alias", "", /is "", not a non-empty string/u],
  ["a blank reason", "legacy-switch-alias", " ", /is " ", not "<category>: <why>: <link/u],
  ["no category", "legacy-switch-alias", `x: ${REASON.slice(16)}`, /not "<category>: <why>/u],
  ["no link", "legacy-switch-alias", "false-positive: a sample", /not "<category>: <why>/u],
  ["an unknown rule", "gh-label", REASON, /gh-label names no rule of components\/literal-ban/u],
  ["the model rule", "model-version", REASON, /model-version names no rule of components/u],
  ["the account rule", "known-account-id", REASON, /known-account-id names no rule of components/u],
]) {
  test(`an exception with ${name} is an invalid setting`, (t) => {
    const ratchets = { bannedLiteralExceptions: { [rule]: { [SCRIPT]: reason } } };
    const rootDir = usePullRequest(t, {
      base: {},
      head: { "automation.json": automation(ratchets) },
    });
    assert.throws(() => runPolicyRatchets({ rootDir }), problem);
  });
}

test("auto mode blocks a new literal even where another rule had an old finding", () => {
  const old = { path: SCRIPT, content: "gh actions-lock\n" };
  const autoRun = (head) => evaluate(head, { baseFiles: [old], ratchets: { mode: "auto" } });
  assert.deepEqual(blockedRules(autoRun(old)), []);
  assert.deepEqual(blockedRules(autoRun({ ...old, content: ALIAS_SCRIPT.content })), [
    "legacy-switch-alias",
  ]);
});

const ACTORS = "src/actors.mjs";
const ACCOUNT = `const reviewers = [${KNOWN_ACCOUNT.id}];\n`;
const judge = (content, base, { path = ACTORS, ratchets } = {}) => {
  const { blockingFindings, advisoryFindings } = evaluate(
    { path, content },
    { ratchets, ...(base === undefined ? {} : { baseFiles: [{ path, content: base }] }) },
  );
  const linesOf = (findings) => findings.map(({ rule, line }) => [rule, line]);
  return { blocked: linesOf(blockingFindings), advised: linesOf(advisoryFindings) };
};
const found = (line) => [["known-account-id", line]];

for (const [name, content, base, path] of [
  ["in a list", ACCOUNT, "", ACTORS],
  ["in a named constant", `export const BOT_ID = ${KNOWN_ACCOUNT.id};\n`, "", ACTORS],
  ["in compact JSON", `const bot = '{"id":${KNOWN_ACCOUNT.id}}';\n`, "", ACTORS],
  ["in an e-mail address", `git config user.email "${KNOWN_ACCOUNT.id}+bot@x"\n`, "", SCRIPT],
  ["in a workflow", `if: github.actor_id == ${KNOWN_ACCOUNT.id}\n`, "", WORKFLOW],
]) {
  test(`blocks the ID of a known account that a change adds ${name}`, () => {
    assert.deepEqual(judge(content, base, { path }), { blocked: found(1), advised: [] });
  });
}

const list = (...ids) => `const reviewers = [${ids.join(", ")}];\n`;
for (const [name, content, advisedCount] of [
  ["on a line of its own", `${ACCOUNT}${ACCOUNT}`, 1],
  ["on the same line", list(KNOWN_ACCOUNT.id, KNOWN_ACCOUNT.id), 1],
  ["of another account on the same line", list(KNOWN_ACCOUNT.id, OTHER_ACCOUNT.id), 1],
  ["of another account in its place", list(OTHER_ACCOUNT.id), 0],
]) {
  test(`blocks one more copy of a known account ID ${name}`, () => {
    const { blocked, advised } = judge(content, ACCOUNT);
    assert.deepEqual([blocked.length, advised.length], [1, advisedCount]);
  });
}

for (const [name, content, base, ratchets] of [
  ["an old copy", ACCOUNT, ACCOUNT],
  ["an old copy that moves", `\n${ACCOUNT}`, ACCOUNT],
  ["a file without a base", ACCOUNT, undefined],
  ["a new copy where banned literals only warn", ACCOUNT, "", { bannedLiterals: "warn" }],
]) {
  test(`only advises about a known account ID in ${name}`, () => {
    const { blocked, advised } = judge(content, base, { ratchets });
    assert.deepEqual([blocked, advised.map(([rule]) => rule)], [[], ["known-account-id"]]);
  });
}

for (const [name, content, settings] of [
  ["another long number", "const FIELD_ID = 12345678;\n", {}],
  ["a longer number that holds the ID", `const at = 1${KNOWN_ACCOUNT.id};\n`, {}],
  ["a read of the list", "const { actors } = readTrustedList(process.env);\n", {}],
  ["a test", ACCOUNT, { path: "src/actors.test.mjs" }],
  ["a test fixture", ACCOUNT, { path: "src/review-fixtures.cjs" }],
  ["a repository without banned literals", ACCOUNT, { ratchets: { bannedLiterals: false } }],
]) {
  test(`the known account rule reports nothing for ${name}`, () => {
    assert.deepEqual(judge(content, "", settings), { blocked: [], advised: [] });
  });
}
