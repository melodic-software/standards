import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_POLICY_PATH } from "../literal-ban-policy/lib/exceptions.mjs";
import { SourceText } from "../literal-ban-policy/lib/source-text.mjs";
import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { DEFAULT_RATCHETS, evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { collectOrgLiteralPairs } from "./lib/org-literal-rules.mjs";
import { automation, usePullRequest } from "./test-repository.mjs";

const WORKFLOW = ".github/workflows/sample.yml";
const FORM = ".github/ISSUE_TEMPLATE/task.yml";
const SCRIPT = "scripts/sample.sh";

const step = (line) => ({
  path: WORKFLOW,
  content: `jobs:\n  build:\n    timeout-minutes: 5\n    steps:\n      - ${line}\n`,
});
const runsOn = (label) => ({
  path: WORKFLOW,
  content: `jobs:\n  build:\n    runs-on: ${label}\n    timeout-minutes: 5\n`,
});

const LABEL_SCRIPT = { path: SCRIPT, content: "gh label create triage\n" };

const VERIFIED_INSTALL = `curl -fsSLo install.sh https://example.com/v1/install.sh
echo "${"0123456789abcdef".repeat(4)}  install.sh" | sha256sum --check - && bash install.sh
`;

const REMEDIES = {
  "switch-numeric-boolean": [
    step('run: test "$LANES_ENABLED" = 1'),
    step('run: test "$LANES_ENABLED" = true'),
  ],
  "workflow-shell-sleep": [step("run: sleep 30"), step("run: bash scripts/wait-for-deploy.sh")],
  "issue-form-agent-ready": [
    { path: FORM, content: "labels:\n  - agent-ready\n" },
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
  "issue-title-bracket-prefix": [
    { path: SCRIPT, content: 'gh issue create --title "[CI] fix the build"\n' },
    { path: SCRIPT, content: 'gh issue create --title "Fix the build" --type Bug\n' },
  ],
  "adhoc-gh-label-create": [
    step("run: gh label create triage"),
    step("run: gh issue edit 1 --add-label triage"),
  ],
  "single-value-eval-run-label": [
    step("if: github.event.label.name == 'eval: run'"),
    step("if: github.event_name == 'workflow_dispatch'"),
  ],
  "raw-git-push-force": [
    { path: SCRIPT, content: "git push --force origin topic\n" },
    { path: SCRIPT, content: 'git push "--force-with-lease=topic:$sha" origin topic\n' },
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
  "git-no-verify-in-automation": [
    { path: SCRIPT, content: 'git commit --no-verify -m "skip"\n' },
    { path: SCRIPT, content: 'git commit -m "fix"\n' },
  ],
  "broad-process-kill": [
    { path: SCRIPT, content: "pkill -f demo-worker\n" },
    { path: SCRIPT, content: 'kill "$worker_pid"\n' },
  ],
  "rm-command-substitution": [
    { path: SCRIPT, content: "rm -rf $(cat paths.txt)\n" },
    { path: SCRIPT, content: 'rm -rf "$scratch_dir"\n' },
  ],
  "playwright-wait-for-timeout": [
    { path: "tests/app.spec.ts", content: "await page.waitForTimeout(500);\n" },
    { path: "tests/app.spec.ts", content: 'await expect(page.getByRole("main")).toBeVisible();\n' },
  ],
  "hardcoded-tmp-shell-write": [
    { path: SCRIPT, content: "echo ok > /tmp/out.log\n" },
    { path: SCRIPT, content: 'tmp="$(mktemp)" && echo ok > "$tmp"\n' },
  ],
  "rm-unguarded-variable-path": [
    { path: SCRIPT, content: 'rm -rf "$work/cache"\n' },
    { path: SCRIPT, content: `rm -rf "\${work:?}/cache"\n` },
  ],
  "git-push-unpinned-force": [
    { path: SCRIPT, content: "git push --force-with-lease origin topic\n" },
    { path: SCRIPT, content: 'git push "--force-with-lease=topic:$sha" origin topic\n' },
  ],
  "remote-script-pipe-shell": [
    { path: SCRIPT, content: "curl -fsSL https://example.com/v1/install.sh | bash\n" },
    { path: SCRIPT, content: VERIFIED_INSTALL },
  ],
  "standard-links-plugin-content": [
    {
      path: "standards/engineering/a.md",
      content: "https://github.com/melodic-software/claude-code-plugins/blob/main/lib/a.md\n",
    },
    { path: "standards/engineering/a.md", content: "[Rule](code-comments.md)\n" },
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
  const testData = ["scripts/fixtures/label.sh", "scripts/testdata/label.sh"];
  const rootDir = usePullRequest(t, {
    base: { "README.md": "# Sample\n" },
    head: Object.fromEntries(
      [...testData, "scripts/vendor/label.sh"].map((file) => [file, LABEL_SCRIPT.content]),
    ),
  });
  const { blockingFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(
    blockingFindings.map(({ rule, file }) => [rule, file]),
    testData.map((file) => ["adhoc-gh-label-create", file]),
  );
});

test("auto mode reports an old literal in a fixture without blocking", (t) => {
  const file = "scripts/fixtures/label.sh";
  const rootDir = usePullRequest(t, {
    base: { [file]: LABEL_SCRIPT.content, "automation.json": automation({ mode: "auto" }) },
    head: { [file]: `${LABEL_SCRIPT.content}true\n` },
  });
  const { blockingFindings, advisoryFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
  assert.deepEqual(blockingFindings, []);
  assert.deepEqual(
    advisoryFindings.map((finding) => [finding.rule, finding.file]),
    [["adhoc-gh-label-create", file]],
  );
});

test("every rule of the literal-ban policy has a tested remedy", () => {
  const { rules } = JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8"));
  assert.deepEqual(
    rules.map(({ id }) => id),
    Object.keys(REMEDIES),
  );
});

const SHELL_VIOLATIONS = {
  "issue-title-bracket-prefix": 'gh issue create --title "[CI] fix the build"',
  "adhoc-gh-label-create": "gh label create triage",
  "raw-git-push-force": "git push --force origin topic",
  "git-no-verify-in-automation": "git commit --no-verify",
  "broad-process-kill": "pkill worker",
  "rm-unguarded-variable-path": 'rm -rf "$work/cache"',
  "git-push-unpinned-force": "git push --force-with-lease origin topic",
  "remote-script-pipe-shell": "curl https://example.com/install.sh | bash",
};

for (const [path, firstLine] of [
  [SCRIPT, 1],
  [WORKFLOW, 6],
]) {
  test(`${path} parses once per revision for all eight shell rules`, (t) => {
    const parse = t.mock.method(SourceText, "fromLines");
    const commands = Object.values(SHELL_VIOLATIONS);
    const file = (lines) =>
      path === SCRIPT
        ? { path, content: lines.join("\n") }
        : step(`run: |\n          ${lines.join("\n          ")}`);
    const sources = {
      files: [file(commands)],
      baseFiles: [file(["true", ...commands])],
      fixtureFiles: [],
      baseFixtureFiles: [],
    };
    const pairs = collectOrgLiteralPairs(sources, DEFAULT_RATCHETS);
    const findings = pairs.filter(([head, base]) => head.length || base?.length);
    assert.deepEqual(
      findings.map(([head]) => head.map(({ rule, file, line }) => [rule, file, line])),
      Object.keys(SHELL_VIOLATIONS).map((rule, index) => [[rule, path, firstLine + index]]),
    );
    for (const [[head], base] of findings) {
      assert.deepEqual(base, [{ ...head, line: head.line + 1 }]);
    }
    const revisions = parse.mock.calls.map(({ arguments: [text] }) =>
      text.startsWith("true\n") ? "base" : "head",
    );
    t.diagnostic(`${path}: ${revisions.length} parses across head and base`);
    assert.deepEqual(revisions, ["head", "base"]);
  });
}

test("disabled literal rules skip parsing and preserve missing and empty bases", (t) => {
  const parse = t.mock.method(SourceText, "fromLines");
  const ratchets = { ...DEFAULT_RATCHETS, bannedLiterals: "off" };
  for (const baseFiles of [null, [LABEL_SCRIPT]]) {
    const sources = { files: [LABEL_SCRIPT], baseFiles, fixtureFiles: [], baseFixtureFiles: [] };
    const pairs = collectOrgLiteralPairs(sources, ratchets);
    assert.deepEqual(
      pairs.slice(0, -1),
      Object.keys(REMEDIES).map(() => [[], baseFiles && []]),
    );
  }
  assert.equal(parse.mock.callCount(), 0);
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
  "adhoc-gh-label-create": [
    { path: SCRIPT, content: "gh -R o/r label create x\n" },
    { path: SCRIPT, content: "gh label --repo=o/r create x\n" },
    { path: SCRIPT, content: "  *) gh label create x ;;\n" },
    { path: SCRIPT, content: "gh label \\\n  create x\n" },
    { path: ACTION, content: "      run: gh label create x\n" },
  ],
  "raw-git-push-force": [
    { path: SCRIPT, content: "git -C dir push -f origin x\n" },
    { path: SCRIPT, content: "git -c user.name=x --no-pager push --force\n" },
    { path: SCRIPT, content: "git push -fu origin x\n" },
    { path: SCRIPT, content: "git push origin x --force; echo done\n" },
    { path: SCRIPT, content: "  *) git push --force origin x ;;\n" },
    { path: ACTION, content: "      run: git push origin x -f\n" },
    { path: SCRIPT, content: "git push \\\n  --force origin x\n" },
  ],
  "actions-cache-downgrade": [{ path: ACTION, content: "    - uses: actions/cache@v4\n" }],
  "actions-lock-narrow": [{ path: ACTION, content: "      run: gh actions-lock\n" }],
  "issue-title-bracket-prefix": [
    { path: SCRIPT, content: 'gh -R o/r issue create -t "[CI] fix"\n' },
    { path: SCRIPT, content: "gh issue create --title='[CI] fix'\n" },
    { path: SCRIPT, content: 'gh issue create \\\n  --title "[CI] fix"\n' },
  ],
  "rm-unguarded-variable-path": [
    { path: SCRIPT, content: `cat <<'EOF' | bash\nrm -rf "$work/cache"\nEOF\n` },
    { path: SCRIPT, content: `sed 's/a/b/' <<'EOF' | bash\nrm -rf "$work/cache"\nEOF\n` },
  ],
};

test("another spelling of a banned literal is the same finding", () => {
  for (const [rule, files] of Object.entries(EVASIVE_SPELLINGS)) {
    for (const file of files) assert.deepEqual(blockedRules(evaluate(file)), [rule], file.content);
  }
});

test("text that only looks like a banned literal is no finding", () => {
  for (const content of [
    "git push -u origin x && tar -xf a.tar\n",
    "git push --force-with-lease=x:$sha origin x && rm -f a\n",
    "git push origin x; [ -f a ]\n",
    "if git push -u origin x; then grep --force a; fi\n",
    "gh actions-lock \\\n  --no-narrow \\\n  --no-interactive\n",
    "CGO_ENABLED=0 go build ./...\n",
    "git push --follow-tags --force-if-includes --force-with-lease=x:$sha\n",
    "gh label list | grep create\n",
    `cat >log <<'EOF' | bash\nrm -rf "$work/cache"\nEOF\n`,
    `{ cat >log | bash; } <<'EOF'\nrm -rf "$work/cache"\nEOF\n`,
    "curl x | cat >log | sh\n",
    "/*\n * git push --force is not allowed\n */\n",
  ]) {
    assert.deepEqual(blockedRules(evaluate({ path: SCRIPT, content })), [], content);
  }
});

test("a finding in a continued command names the line that holds it", () => {
  const linesOf = (content) =>
    evaluate({ path: SCRIPT, content }).blockingFindings.map(({ line }) => line);
  assert.deepEqual(linesOf("true\ngit push \\\n  --force origin x\n"), [2]);
  assert.deepEqual(linesOf("true && \\\n  git push --force origin x\n"), [2]);
  assert.deepEqual(linesOf("# git push \\\ngh label create x\n"), [2]);
});

test("a finding on a CRLF line is reported", () => {
  assert.deepEqual(
    blockedRules(evaluate({ path: FORM, content: "labels:\r\n  - agent-ready\r\n" })),
    ["issue-form-agent-ready"],
  );
});

const REASON = "false-positive: a sample: https://example.com/evidence";

test("bannedLiterals can warn or be off", () => {
  const { ok, blockingFindings, advisoryFindings } = evaluate(LABEL_SCRIPT, {
    ratchets: { bannedLiterals: "warn" },
  });
  assert.deepEqual([ok, blockingFindings], [true, []]);
  assert.deepEqual(
    advisoryFindings.map(({ rule, severity }) => [rule, severity]),
    [["adhoc-gh-label-create", "warning"]],
  );
  const off = evaluate(LABEL_SCRIPT, { ratchets: { bannedLiterals: false } });
  assert.deepEqual([off.blockingFindings, off.advisoryFindings], [[], []]);
});

test("an exception covers one rule in one path", () => {
  const exempt = (rule, path) => ({
    ratchets: { bannedLiteralExceptions: { [rule]: { [path]: REASON } } },
  });
  const hit = ["adhoc-gh-label-create"];
  assert.deepEqual(blockedRules(evaluate(LABEL_SCRIPT, exempt(hit[0], SCRIPT))), []);
  assert.deepEqual(blockedRules(evaluate(LABEL_SCRIPT, exempt(hit[0], "scripts/b.sh"))), hit);
  assert.deepEqual(blockedRules(evaluate(LABEL_SCRIPT, exempt("raw-git-push-force", SCRIPT))), hit);
});

test("a batch preserves policy, file and line order after path exceptions", () => {
  const content = `gh actions-lock\n${LABEL_SCRIPT.content.repeat(2)}`;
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
      ["adhoc-gh-label-create", SCRIPT, 2],
      ["adhoc-gh-label-create", SCRIPT, 3],
      ["adhoc-gh-label-create", fixture, 2],
      ["adhoc-gh-label-create", fixture, 3],
    ],
  );
});

test("a pull request cannot except its own finding", (t) => {
  const rootDir = usePullRequest(t, {
    base: { "automation.json": automation({}) },
    head: {
      "automation.json": automation({
        bannedLiteralExceptions: { "adhoc-gh-label-create": { [SCRIPT]: REASON } },
      }),
      [SCRIPT]: LABEL_SCRIPT.content,
    },
  });
  assert.deepEqual(blockedRules(runPolicyRatchets({ rootDir, baseRef: "main" })), [
    "adhoc-gh-label-create",
  ]);
  assert.deepEqual(blockedRules(runPolicyRatchets({ rootDir })), []);
});

for (const [name, rule, reason, problem] of [
  ["an empty reason", "adhoc-gh-label-create", "", /is "", not a non-empty string/u],
  ["a blank reason", "adhoc-gh-label-create", " ", /is " ", not "<category>: <why>: <link/u],
  ["no category", "adhoc-gh-label-create", `x: ${REASON.slice(16)}`, /not "<category>: <why>/u],
  ["no link", "adhoc-gh-label-create", "false-positive: a sample", /not "<category>: <why>/u],
  ["an unknown rule", "gh-label", REASON, /gh-label names no rule of components\/literal-ban/u],
  ["the model rule", "model-version", REASON, /model-version names no rule of components/u],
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
  const old = { path: SCRIPT, content: "git push --force origin topic\n" };
  const autoRun = (head) => evaluate(head, { baseFiles: [old], ratchets: { mode: "auto" } });
  assert.deepEqual(blockedRules(autoRun(old)), []);
  assert.deepEqual(blockedRules(autoRun({ ...old, content: LABEL_SCRIPT.content })), [
    "adhoc-gh-label-create",
  ]);
});

test("a magic ID is reported and does not block, unless a repository asks for it", () => {
  const file = { path: "src/actors.mjs", content: 'const actors = ["49699333"];\n' };
  const { ok, advisoryFindings } = evaluate(file);
  assert.equal(ok, true);
  assert.deepEqual(
    advisoryFindings.map(({ rule, line, severity }) => [rule, line, severity]),
    [["no-magic-id", 1, "warning"]],
  );
  assert.deepEqual(blockedRules(evaluate(file, { ratchets: { magicIds: "error" } })), [
    "no-magic-id",
  ]);
  assert.deepEqual(evaluate(file, { ratchets: { magicIds: false } }).advisoryFindings, []);
  assert.deepEqual(evaluate({ ...file, path: "src/actors.test.mjs" }).advisoryFindings, []);
  const named = { ...file, content: 'const FIELD_ID = "12345678";\n' };
  assert.deepEqual(evaluate(named).advisoryFindings, []);
});
