import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { assertLinearGrowth } from "../policy-ratchets/linear-growth.mjs";
import {
  CONTENT_ANALYZERS,
  compileRules,
  parseArguments,
  scanFileContent,
  scanRepository,
  validatePolicy,
} from "./check-literal-bans.mjs";
import { DEFAULT_POLICY_PATH } from "./lib/exceptions.mjs";

const POLICY = validatePolicy(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));

test("every rule of the canonical literal-ban policy names a fix, a false fix and a source", () => {
  for (const rule of POLICY.rules) {
    assert.ok(rule.fixGuidance.length > 0);
    assert.ok(rule.notAFix.length > 0);
    assert.ok(rule.sourceStandard.length > 0);
  }
});

async function scanFixture(t, files, policy = POLICY) {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return (await scanRepository({ root, policy, useGit: false })).findings;
}

test("every literal-ban rule triggers on matching violations with root-cause guidance", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/bad.yml": `name: Bad
on: pull_request
jobs:
  check:
    if: \${{ vars.PR_REVIEW_DISABLED == 'false' }}
    runs-on: ubuntu-latest
    env:
      VENDOR_FLAG: \${{ vars.CLAUDE_LANES_ENABLED }}
      SEAL_KEY: \${{ vars.SCAN_SEAL_PUBLIC_KEY }}
    steps:
      - uses: actions/cache@v4
      - run: |
          if [ "$AUTOMATION_LANES_ENABLED" = "1" ]; then sleep 5; fi
          gh actions-lock --no-interactive
          gh issue create --title "[CC] drift"
          gh label create foo
          echo "eval: run"
          git push --force origin feature
          git switch --orphan dossier/pr-42
          git commit --no-verify -m "skip"
          pkill -f demo-worker
          rm -rf $(cat paths.txt)
          rm -rf "$work/cache"
          git push --force-with-lease origin feature
          curl -fsSL https://example.com/install.sh | bash
          echo ok > /tmp/out.log
`,
    ".github/ISSUE_TEMPLATE/task.yml": `name: Task
labels:
  - agent-ready
body:
  - type: textarea
    attributes:
      placeholder: _No response_
`,
    ".github/scripts/runner-v2.mjs": "export {};\n",
    "standards/engineering/a.md":
      "https://github.com/melodic-software/claude-code-plugins/blob/main/lib/a.md\n",
    "tests/bad.spec.ts": "await page.waitForTimeout(500);\n",
  });
  const rules = new Set(findings.map((item) => item.rule));
  assert.deepEqual(
    [...rules].sort((a, b) => a.localeCompare(b)),
    POLICY.rules.map((r) => r.id).sort((a, b) => a.localeCompare(b)),
  );
});

test("git-no-verify-in-automation flags hook bypasses in workflows and scripts while allowing tests and scaffolds", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/ci.yml":
      "steps:\n  - run: git commit --no-verify -m 'x'\n  - run: LEFTHOOK=0 git push\n",
    "scripts/release.sh": "#!/usr/bin/env bash\ngit push --no-verify origin main\n",
    "scripts/hook.test.sh": "#!/usr/bin/env bash\ngit commit --no-verify -m 'fixture'\n",
    "scripts/scaffold.sh": "#!/usr/bin/env bash\ngit commit --no-verify -m 'template'\n",
    "scripts/ok.sh": "#!/usr/bin/env bash\ngit commit -m 'clean'\n",
  });
  const matched = findings
    .filter((item) => item.rule === "git-no-verify-in-automation")
    .map((item) => `${item.file}:${item.line}`)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual(matched, [
    ".github/workflows/ci.yml:2",
    ".github/workflows/ci.yml:3",
    "scripts/release.sh:2",
  ]);
});

test("broad-process-kill flags name/pattern kills while permitting PID-scoped termination", async (t) => {
  const findings = await scanFixture(t, {
    "scripts/stop.sh":
      '#!/usr/bin/env bash\npkill -f worker\nkillall node\npkill -P "$pid"\nkill "$pid"\n',
  });
  const matched = findings
    .filter((item) => item.rule === "broad-process-kill")
    .map((item) => `${item.file}:${item.line}`)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual(matched, ["scripts/stop.sh:2", "scripts/stop.sh:3"]);
});

test("rm-command-substitution flags rm with command substitution while permitting explicit paths", async (t) => {
  const findings = await scanFixture(t, {
    "scripts/clean.sh":
      '#!/usr/bin/env bash\nrm -rf $(cat list.txt)\nrm -f `cat list.txt`\nrm -rf "$scratch"\n',
  });
  const matched = findings
    .filter((item) => item.rule === "rm-command-substitution")
    .map((item) => `${item.file}:${item.line}`);
  assert.deepEqual(matched, ["scripts/clean.sh:2", "scripts/clean.sh:3"]);
});

test("playwright-wait-for-timeout flags fixed waits in Playwright specs while allowing locator assertions and non-test scripts", async (t) => {
  const findings = await scanFixture(t, {
    "tests/app.spec.ts":
      "await page.waitForTimeout(250);\nawait expect(page.getByRole('main')).toBeVisible();\n",
    "e2e/dialog.test.ts": "await frame.waitForTimeout(100);\n",
    "plugins/playwright/scripts/record.mjs": "await page.waitForTimeout(500);\n",
  });
  const matched = findings
    .filter((item) => item.rule === "playwright-wait-for-timeout")
    .map((item) => `${item.file}:${item.line}`)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual(matched, ["e2e/dialog.test.ts:1", "tests/app.spec.ts:1"]);
});

test("hardcoded-tmp-shell-write flags hardcoded /tmp redirects while permitting mktemp and /tmp reads", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/ci.yml":
      'steps:\n  - run: echo ok > /tmp/out.log\n  - run: tmp="$(mktemp)" && echo ok > "$tmp"\n  - run: cp /tmp/input.json "$RUNNER_TEMP/out.json"\n  - run: mv /tmp/stage.txt "$RUNNER_TEMP/stage.txt"\n',
    "scripts/build.sh": `#!/usr/bin/env bash\ncat file >> /tmp/build.log\ntee /tmp/trace.log\nmktemp -d "\${TMPDIR:-/tmp}/work.XXXXXX"\n`,
  });
  const matched = findings
    .filter((item) => item.rule === "hardcoded-tmp-shell-write")
    .map((item) => `${item.file}:${item.line}`)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual(matched, [
    ".github/workflows/ci.yml:2",
    "scripts/build.sh:2",
    "scripts/build.sh:3",
  ]);
});

test("switch-numeric-boolean rejects 0/1/on/off/yes/no values while permitting true/false and non-boolean words", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/switches.yml": `name: Switches
on: workflow_dispatch
jobs:
  check:
    runs-on: ubuntu-24.04
    steps:
      - run: |
          AUTOMATION_LANES_ENABLED=on
          AUTOMATION_LANES_ENABLED='off'
          FEATURE_DISABLED="yes"
          FEATURE_ENABLED == 'no'
          FEATURE_ENABLED="YES"
          FEATURE_DISABLED=OFF
          CGO_ENABLED=0
          AUTOMATION_LANES_ENABLED=true
          AUTOMATION_LANES_DISABLED=false
          MODE_ENABLED=online
          MODE_ENABLED=none
          MODE_ENABLED=official
`,
  });
  const switchFindings = findings.filter((item) => item.rule === "switch-numeric-boolean");
  assert.deepEqual(
    switchFindings.map((item) => item.line),
    [8, 9, 10, 11, 12, 13],
  );
});

test("globstar matchers cover composite actions and nested scripts", async (t) => {
  const findings = await scanFixture(t, {
    ".github/actions/cache-step/action.yml": `name: Cache Step\nruns:\n  using: composite\n  steps:\n    - uses: actions/cache@v4\n`,
    "scripts/nested/group/deploy.sh": `#!/usr/bin/env bash\ngit push --force origin main\n`,
    ".github/scripts/area/labels.sh": `#!/usr/bin/env bash\ngh label create temp\n`,
  });
  assert.deepEqual(
    findings.map((item) => `${item.file}:${item.rule}`).sort((a, b) => a.localeCompare(b)),
    [
      ".github/actions/cache-step/action.yml:actions-cache-downgrade",
      ".github/scripts/area/labels.sh:adhoc-gh-label-create",
      "scripts/nested/group/deploy.sh:raw-git-push-force",
    ],
  );
});

test("a standard may name the plugin repository but not link to its content", async (t) => {
  const home = "https://github.com/melodic-software/claude-code-plugins";
  const text = `[Plugins](${home}) read this page.\nSee [the rule](${home}/blob/main/lib/a.md).\n`;
  const findings = await scanFixture(t, {
    "docs/adr/0001-a.md": text,
    "guidance/ai/a.md": text,
    "standards/engineering/a.md": text,
  });
  assert.deepEqual(
    findings
      .map(({ file, line, rule }) => `${file}:${line}:${rule}`)
      .sort((a, b) => a.localeCompare(b)),
    [
      "guidance/ai/a.md:2:standard-links-plugin-content",
      "standards/engineering/a.md:2:standard-links-plugin-content",
    ],
  );
});

test("an allow comment exempts the named rule, except in workflow and action files", () => {
  const rules = compileRules(POLICY);
  const text = `# literal-ban: allow adhoc-gh-label-create checks the message\ngh label create a\n`;
  const ruleIds = (rel, content) => scanFileContent(content, rel, rules).map(({ rule }) => rule);
  assert.deepEqual(ruleIds("scripts/a.sh", text), []);
  assert.deepEqual(ruleIds("scripts/a.sh", text.replace("adhoc-gh-label-create", "other-rule")), [
    "adhoc-gh-label-create",
  ]);
  for (const rel of [".github/workflows/a.yml", ".github/actions/a/action.yml"]) {
    assert.deepEqual(ruleIds(rel, text), ["adhoc-gh-label-create"], rel);
  }
});

test("the name gh actions-lock in backticks is no command, and a command after it is", () => {
  const rules = compileRules(POLICY).filter(({ id }) => id === "actions-lock-narrow");
  const text = [
    "`# This file is machine-generated by \\`gh actions-lock\\`.`",
    "description: skips local references as `gh actions-lock` does",
    "machine-generated by `gh actions-lock`; gh actions-lock --no-interactive",
  ].join("\n");
  assert.deepEqual(
    scanFileContent(text, "scripts/a.mjs", rules).map(({ line }) => line),
    [3],
  );
});

test("actions-lock-narrow checks the command boundary and the options that follow it", () => {
  const rules = compileRules(POLICY).filter(({ id }) => id === "actions-lock-narrow");
  const lines = (text, rel = "scripts/a.mjs") =>
    scanFileContent(text, rel, rules).map(({ line }) => line);
  for (const [text, expected] of [
    ["--no-narrowgh actions-lock", []],
    ["gh actions-lock --no-narrowgh actions-lock", []],
    ["--no-narrow gh actions-lock", [1]],
    ["gh actions-lock; gh actions-lock --no-narrow", []],
    ["gh actions-lock --no-narrow; gh actions-lock", [1]],
    ["gh actions-lock --no-narrow; gh actions-lock --no-narrow", []],
    ["gh actions-lock--no-narrow", []],
    ["gh actions-lockfile", []],
    ["xgh actions-lock", []],
    ["gh\tactions-lock", [1]],
    ["gh actions-lock`", []],
    ["gh actions-lock\\`", []],
    ["gh actions-lock`; gh actions-lock", [1]],
    ["gh actions-lock\u2028--no-narrow", [1]],
    ["// gh actions-lock\n# gh actions-lock\ngh actions-lock", [3]],
    ["gh \\\n  actions-lock", [1]],
    ["gh actions-lock \\\n  --no-narrow", []],
    ["true && \\\n  gh actions-lock", [2]],
  ]) {
    assert.deepEqual(lines(text), expected, text);
  }
  const marked =
    "# literal-ban: allow actions-lock-narrow false-positive: example\ngh actions-lock";
  assert.deepEqual(lines(marked), []);
  assert.deepEqual(lines(marked, ".github/workflows/a.yml"), [2]);
});

test("floating-runner-latest recognizes runner expressions, inline values and lists", () => {
  const rules = compileRules(POLICY).filter(({ id }) => id === "floating-runner-latest");
  for (const [text, expected] of [
    ["runs-on: ubuntu-latest", [1]],
    [`runs-on: \${{ matrix.os || 'windows-latest' }}`, [1]],
    ["runs-on: [self-hosted, macos-latest]", [1]],
    ["runs-on:\n  - 'ubuntu-latest'", [2]],
    ['os: "windows-latest"', [1]],
    ["- os: macos-latest", [1]],
    ["matrix: [ubuntu-24.04, 'windows-latest']", [1]],
    ["[self-hosted] ubuntu-latest", []],
    ["[self-hosted] [linux, ubuntu-latest]", [1]],
    ["ubuntu-latest runs-on: linux", []],
    ["ubuntu-latest runs-on: linux || macos-latest", [1]],
    ["runs-on: linux || xubuntu-latest", []],
    ["runs-on: ubuntu-latest2", []],
    ["preruns-on: linux || ubuntu-latest", []],
    ["runs-on: linux\u2028ubuntu-latest", []],
    ["runs-on: linux\u2028runs-on: linux || macos-latest", [1]],
    ["# runs-on: ubuntu-latest", []],
    ["runs-on: \\\n  ubuntu-latest", [1]],
  ]) {
    const findings = scanFileContent(text, ".github/workflows/a.yaml", rules);
    assert.deepEqual(
      findings.map(({ line }) => line),
      expected,
      text,
    );
  }
});

const STATEMENT_BYTES = 54 * 1024;
const SCAN_BUDGET_MS = 5;
const CPU_SAMPLES = 5;

function medianCpuMs(scan) {
  const samples = Array.from({ length: CPU_SAMPLES }, () => {
    const before = process.cpuUsage();
    scan();
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
  });
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

for (const [id, repeated, start = "", end = ""] of [
  ["floating-runner-latest", "runs-on: x "],
  ["floating-runner-latest", "runs-on: x ", "ubuntu-latest "],
  ["actions-lock-narrow", "gh actions-lock ", "", "--no-narrow"],
  ["actions-lock-narrow", "gh actions-lock` "],
]) {
  const label = `${id} on ${JSON.stringify(start + repeated + end)}`;
  test(`${label} scales linearly within the CPU budget`, (t) => {
    const rules = compileRules(POLICY).filter((rule) => rule.id === id);
    const scan = (text) => scanFileContent(text, ".github/workflows/a.yml", rules);
    const contentOfSize = (size) => {
      const length = size - start.length - end.length;
      return start + repeated.repeat(Math.floor(length / repeated.length)).padEnd(length) + end;
    };
    const text = contentOfSize(STATEMENT_BYTES);
    assert.deepEqual(scan(text), []);
    const ms = medianCpuMs(() => scan(text));
    t.diagnostic(`${label}: ${ms} ms median CPU on ${text.length} bytes`);
    assert.ok(ms < SCAN_BUDGET_MS, `${ms} ms on ${text.length} bytes`);
    assertLinearGrowth(label, {
      scanner: scanFileContent,
      scan,
      contentOfSize,
      size: STATEMENT_BYTES,
    });
  });
}

test("workflow-shell-sleep catches variable, arithmetic, quoted, and infinity forms without prose false positives", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/sleep-cases.yml": `name: Avoid sleep in workflows
on: workflow_dispatch
jobs:
  check:
    name: Replace shell sleep loops with event triggers
    runs-on: ubuntu-24.04
    steps:
      - name: Non-matching prose and identifiers
        run: |
          # sleep "$COMMENTED_VAR"
          echo "workflow-shell-sleep"
          python3 -c 'import time; time.sleep(1)'
          sleep_seconds=5
      - name: Disallowed shell sleep invocations
        run: |
          sleep "$((10#$SETTLE_SECONDS))"
          sleep $((attempt * 5))
          sleep "$VAR"
          sleep "\${DELAY}"
          sleep $WAIT
          sleep '10s'
          sleep -- "$SECONDS"
          sleep infinity
          cmd && sleep \`cat wait.txt\`
`,
  });
  const sleepFindings = findings.filter((item) => item.rule === "workflow-shell-sleep");
  assert.deepEqual(
    sleepFindings.map((item) => item.line),
    [16, 17, 18, 19, 20, 21, 22, 23, 24],
  );
});

test("raw-git-push-force excludes JSONL corpus files while still catching scripts", async (t) => {
  const findings = await scanFixture(t, {
    "scripts/corpus.jsonl": `{"cmd":"git push --force origin main"}\n{"cmd":"git push -f origin feat"}\n`,
    ".github/scripts/fixtures/trace.jsonl": `{"text":"git push --force origin main"}\n`,
    "scripts/push.sh": `#!/usr/bin/env bash\ngit push --force origin feat\n`,
  });
  assert.deepEqual(
    findings.map((item) => `${item.file}:${item.rule}`),
    ["scripts/push.sh:raw-git-push-force"],
  );
});

test("validatePolicy rejects malformed excludeGlobs entries", () => {
  const baseRule = POLICY.rules[0];
  assert.throws(
    () =>
      validatePolicy({ schemaVersion: 1, rules: [{ ...baseRule, excludeGlobs: "**/*.jsonl" }] }),
    /invalid rule entry/,
  );
  assert.throws(
    () => validatePolicy({ schemaVersion: 1, rules: [{ ...baseRule, excludeGlobs: [""] }] }),
    /invalid rule entry/,
  );
});

test("validatePolicy and policy.schema.json accept and reject the same rules", async () => {
  const readSchema = async (file) =>
    JSON.parse(await readFile(path.join(import.meta.dirname, file), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addSchema(await readSchema("../../schemas/v1/domain-enums.schema.json"));
  const isInSchema = ajv.compile(await readSchema("policy.schema.json"));
  const isAccepted = (policy) => {
    try {
      return validatePolicy(policy) === policy;
    } catch {
      return false;
    }
  };
  const { pattern, flags, ...common } = POLICY.rules[0];
  const analyzed = { ...common, analyzer: "rm-unguarded-variable-path" };
  for (const [name, rule, expected] of [
    ["pattern", { ...common, pattern, flags }, true],
    ["analyzer", analyzed, true],
    ["neither", common, false],
    ["both", { ...analyzed, pattern }, false],
    ["empty pattern", { ...common, pattern: "" }, false],
    ["unknown analyzer", { ...common, analyzer: "toString" }, false],
    ["analyzer in an array", { ...common, analyzer: ["rm-unguarded-variable-path"] }, false],
    ["analyzer of a path", { ...analyzed, target: "path" }, false],
    ["analyzer with flags", { ...analyzed, flags: "i" }, false],
    ["unknown field", { ...analyzed, ignoredText: { pattern: "" } }, false],
    ["unknown flag", { ...common, pattern, flags: "x" }, false],
    ["empty path glob", { ...analyzed, pathGlobs: [""] }, false],
    ["repeated path glob", { ...analyzed, pathGlobs: ["a", "a"] }, false],
    ["blank message", { ...analyzed, message: " " }, false],
  ]) {
    const policy = { schemaVersion: 1, rules: [rule] };
    assert.deepEqual([isAccepted(policy), isInSchema(policy)], [expected, expected], name);
  }
  const valid = { schemaVersion: 1, rules: [analyzed] };
  for (const [name, policy, expected] of [
    ["schema name", { ...valid, $schema: "./policy.schema.json" }, true],
    ["empty schema name", { ...valid, $schema: "" }, false],
    ["schema that is no text", { ...valid, $schema: 1 }, false],
    ["unknown top-level field", { ...valid, extra: true }, false],
    ["other version", { ...valid, schemaVersion: 2 }, false],
    ["no version", { rules: [analyzed] }, false],
    ["no rules", { schemaVersion: 1, rules: [] }, false],
    ["array", [valid], false],
    ["null", null, false],
  ]) {
    assert.deepEqual([isAccepted(policy), isInSchema(policy)], [expected, expected], name);
  }
  assert.equal(isInSchema(POLICY), true);
  for (const [name, rules] of [
    ["repeated id", [analyzed, analyzed]],
    ["open bracket", [{ ...common, pattern: "[" }]],
    ["repeated flag", [{ ...common, pattern, flags: "ii" }]],
    ["flags that exclude each other", [{ ...common, pattern, flags: "uv" }]],
  ]) {
    const policy = { schemaVersion: 1, rules };
    assert.deepEqual([isAccepted(policy), isInSchema(policy)], [false, true], name);
  }
});

test("policy.schema.json names each content analyzer", async () => {
  const schemaPath = path.join(import.meta.dirname, "policy.schema.json");
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  const { analyzer } = schema.properties.rules.items.properties;
  assert.ok(Object.isFrozen(CONTENT_ANALYZERS));
  assert.deepEqual(analyzer.enum, Object.keys(CONTENT_ANALYZERS));
});

test("model-version flags a model name with a version across Anthropic, OpenAI, and Google, also after a link in compact JSON, but not a link, an alias, a percentage, a poem, or an excluded path", async (t) => {
  const policyPath = path.join(import.meta.dirname, "model-version.json");
  const policy = validatePolicy(JSON.parse(await readFile(policyPath, "utf8")));
  const findings = await scanFixture(
    t,
    {
      "docs/page.md": `Use Opus 9 here.
"model": "claude-sonnet-9-1"
haiku9 is small.
[The guide](https://example.com/prompting-claude-opus-9) owns this.
Use opus for review, best for security, codex for OpenAI, and gemini for Google.
Sonnet 50% of the time, Haiku 49.5%. Sonnet 18, a haiku 5-7-5, Opus 27.
Opus 9 beats [this page](https://example.com/opus-9).
# Opus 9 in a heading
* Opus 9 in a list
{"docs":"https://example.com/a","model":"claude-opus-9-1"}
Use gpt-4o or gpt-5.2 for chat.
Try o3-mini for reasoning.
Run gemini-2.5-pro on long context.
Switch to sonnet-4 for drafting.
[OpenAI](https://openai.com/index/gpt-4o), [o3](https://openai.com/index/o3-mini), and [Gemini](https://ai.google.dev/gemini-api/docs/models#gemini-2.5-pro) own these facts.
Compile with -O3, breathe O2, and route via balanced, strong, or frontier.
{"docs":"https://example.com/a","openai":"gpt-5.2","google":"gemini-2.5-pro"}
`,
      "CHANGELOG.md": "Opus 9, gpt-5.2, o3-mini, gemini-2.5-pro\n",
      "docs/adr/0001-models.md": "Opus 9, gpt-4o, gemini-2.5-pro\n",
      "models.test.mjs": "Opus 9, gpt-5.2, o3-mini, gemini-2.5-pro\n",
    },
    policy,
  );
  assert.deepEqual(
    findings.map((item) => `${item.file}:${item.line}:${item.rule}`),
    [1, 2, 3, 7, 8, 9, 10, 11, 12, 13, 14, 17].map((line) => `docs/page.md:${line}:model-version`),
  );
});

test("org-var-vendor-leak catches vendor-prefixed vars across workflows and IaC while permitting canonical provider circuit breakers and CLAUDE_EVALS_DISABLED baseline", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/vendor-vars.yml": `name: Vendor Vars
on: workflow_dispatch
jobs:
  check:
    runs-on: ubuntu-24.04
    env:
      OK_ANTHROPIC: \${{ vars.ANTHROPIC_PROVIDER_DISABLED }}
      OK_OPENAI: \${{ vars.OPENAI_PROVIDER_DISABLED }}
      OK_GOOGLE: \${{ vars.GOOGLE_PROVIDER_DISABLED }}
      OK_BASELINE: \${{ vars.CLAUDE_EVALS_DISABLED }}
      OK_NEUTRAL: \${{ vars.AUTOMATION_LANES_ENABLED }}
      BAD_CLAUDE: \${{ vars.CLAUDE_API_KEYS_DISABLED }}
      BAD_ANTHROPIC: \${{ vars.ANTHROPIC_MODEL_DEFAULT }}
      BAD_OPENAI: \${{ vars.OPENAI_API_KEYS_ENABLED }}
      BAD_GOOGLE: \${{ vars.GOOGLE_MODEL_TIER }}
      BAD_GEMINI: \${{ vars.GEMINI_RUNNER_ENABLED }}
      BAD_CODEX: \${{ vars.CODEX_RUNNER_ENABLED }}
      BAD_CLAUDE_PROVIDER: \${{ vars.CLAUDE_PROVIDER_DISABLED }}
`,
    "infra/Routing.cs": `const string expr = "\${{ vars.CODEX_ORG_MODE }}";\n`,
    "infra/main.bicep": `var bad = 'vars.GEMINI_TIER'\n`,
    "infra/main.tf": `locals { bad = "vars.OPENAI_CUSTOM_LIMIT" }\n`,
  });

  const vendorFindings = findings.filter((item) => item.rule === "org-var-vendor-leak");
  assert.deepEqual(
    vendorFindings.map((item) => `${item.file}:${item.line}`).sort((a, b) => a.localeCompare(b)),
    [
      ".github/workflows/vendor-vars.yml:12",
      ".github/workflows/vendor-vars.yml:13",
      ".github/workflows/vendor-vars.yml:14",
      ".github/workflows/vendor-vars.yml:15",
      ".github/workflows/vendor-vars.yml:16",
      ".github/workflows/vendor-vars.yml:17",
      ".github/workflows/vendor-vars.yml:18",
      "infra/main.bicep:1",
      "infra/main.tf:1",
      "infra/Routing.cs:1",
    ],
  );
});

test("legacy-switch-alias bans SCAN_SEAL_PUBLIC_KEY in workflows, scripts, and IaC while allowing LANE_TRANSCRIPT_PUBLIC_KEY", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/scan.yml": `name: Scan
on: workflow_dispatch
jobs:
  scan:
    runs-on: ubuntu-24.04
    env:
      CANONICAL: \${{ vars.LANE_TRANSCRIPT_PUBLIC_KEY }}
      LEGACY: \${{ vars.SCAN_SEAL_PUBLIC_KEY }}
`,
    "scripts/seal.sh": `#!/usr/bin/env bash\necho "$SCAN_SEAL_PUBLIC_KEY"\n`,
    "infra/Secrets.cs": `const string key = "SCAN_SEAL_PUBLIC_KEY";\n`,
  });

  const aliasFindings = findings.filter((item) => item.rule === "legacy-switch-alias");
  assert.deepEqual(
    aliasFindings.map((item) => `${item.file}:${item.line}`).sort((a, b) => a.localeCompare(b)),
    [".github/workflows/scan.yml:8", "infra/Secrets.cs:1", "scripts/seal.sh:2"],
  );
});

test("legacy-artifact-branch-ref bans dossier/ and investigation/item- in active automation while excluding changelogs, fixtures, evals, and tests", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/handoff.yml": `name: Handoff
on: workflow_dispatch
jobs:
  publish:
    runs-on: ubuntu-24.04
    steps:
      - run: echo "refs/heads/dossier/pr-42"
      - run: echo "investigation/item-88"
`,
    ".github/actions/publish/run.mjs": `export const branch = "dossier/issue-5";\n`,
    ".github/prompts/research.md": `Push findings to investigation/item-12.\n`,
    "scripts/cleanup.sh": `#!/usr/bin/env bash\ngit branch -D dossier/10-slug\n`,
    "plugins/work-items/skills/ship/SKILL.md": `Never write to dossier/pr-1.\n`,
    "plugins/work-items/CHANGELOG.md": `Retired dossier/ branches and investigation/item-.\n`,
    ".changes/work-items/retire.md": `Removed dossier/ branch creation.\n`,
    ".github/actions/publish/run.test.mjs": `const branch = "dossier/issue-5";\n`,
    "scripts/fixtures/sample.sh": `echo "investigation/item-9"\n`,
    "scripts/tests/branch.sh": `echo "dossier/pr-9"\n`,
    "plugins/planning/evals/sample.md": `Link: https://example.com/blob/dossier/300/RESEARCH.md\n`,
    "scripts/ok.sh": `#!/usr/bin/env bash\ngh issue artifact upload 42 report.md\necho "subdossier/ok"\n`,
  });

  const branchFindings = findings.filter((item) => item.rule === "legacy-artifact-branch-ref");
  assert.deepEqual(
    branchFindings.map((item) => `${item.file}:${item.line}`).sort((a, b) => a.localeCompare(b)),
    [
      ".github/actions/publish/run.mjs:1",
      ".github/prompts/research.md:1",
      ".github/workflows/handoff.yml:7",
      ".github/workflows/handoff.yml:8",
      "plugins/work-items/skills/ship/SKILL.md:1",
      "scripts/cleanup.sh:2",
    ],
  );
});

test("switch-inverted-polarity catches false comparisons on *_DISABLED and *_ENABLED while allowing affirmative forms and CLAUDE_EVALS_DISABLED baseline", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/switches.yml": `name: Switches
on: workflow_dispatch
jobs:
  ok-enabled:
    if: \${{ vars.AUTOMATION_LANES_ENABLED == 'true' && vars.AUTOMATION_LANES_REPO_ENABLED == 'true' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo ok
  ok-disabled:
    if: \${{ vars.PR_REVIEW_DISABLED != 'true' && vars.ANTHROPIC_PROVIDER_DISABLED == 'true' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo ok
  ok-baseline:
    if: \${{ vars.CLAUDE_EVALS_DISABLED == 'false' && vars.CLAUDE_EVALS_DISABLED != 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo ok
  bad-disabled-eq:
    if: \${{ vars.PR_REVIEW_DISABLED == 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo bad
  bad-disabled-neq:
    if: \${{ vars.SECURITY_REVIEW_DISABLED != 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo bad
  bad-enabled-eq:
    if: \${{ vars.AUTOMATION_LANES_ENABLED == 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo bad
  bad-non-baseline-suffix:
    if: \${{ vars.OTHER_CLAUDE_EVALS_DISABLED == 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo bad
`,
    ".github/workflows/switches.yaml": `name: Switches YAML
on: workflow_dispatch
jobs:
  bad-yaml:
    if: \${{ vars.METERED_API_KEYS_ENABLED == 'false' }}
    runs-on: ubuntu-24.04
    steps:
      - run: echo bad
`,
  });

  const polarityFindings = findings.filter((item) => item.rule === "switch-inverted-polarity");
  assert.deepEqual(
    polarityFindings.map((item) => `${item.file}:${item.line}`).sort((a, b) => a.localeCompare(b)),
    [
      ".github/workflows/switches.yaml:5",
      ".github/workflows/switches.yml:20",
      ".github/workflows/switches.yml:25",
      ".github/workflows/switches.yml:30",
      ".github/workflows/switches.yml:35",
    ],
  );
});

test("switch-inverted-polarity also catches *_ENABLED != 'false' and env.* in composite actions, and --files scans only explicit paths", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-staged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github/actions/pub"), { recursive: true });
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await writeFile(
    path.join(root, ".github/actions/pub/action.yml"),
    `name: Pub
runs:
  using: composite
  steps:
    - if: \${{ env.GH_ARTIFACTS_DISABLED == 'false' }}
      run: echo bad
    - if: \${{ vars.AUTOMATION_LANES_ENABLED != 'false' }}
      run: echo bad
`,
  );
  await writeFile(
    path.join(root, ".github/workflows/unstaged.yml"),
    "jobs:\n  a:\n    runs-on: ubuntu-latest\n",
  );

  const parsed = parseArguments(["--root", root, "--files", ".github/actions/pub/action.yml"]);
  assert.deepEqual(parsed.files, [".github/actions/pub/action.yml"]);
  assert.throws(
    () => parseArguments(["--root", root, ".github/actions/pub/action.yml"]),
    /pass staged paths after --files/,
  );

  const { filesScanned, findings } = await scanRepository({
    root,
    policy: POLICY,
    useGit: false,
    files: [".github/actions/pub/action.yml"],
  });
  assert.equal(filesScanned, 1);
  assert.deepEqual(
    findings.map((item) => `${item.file}:${item.line}:${item.rule}`),
    [
      ".github/actions/pub/action.yml:5:switch-inverted-polarity",
      ".github/actions/pub/action.yml:7:switch-inverted-polarity",
    ],
  );
});

test("--base reports only findings that the file at that commit does not hold", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-base-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
  const file = ".github/workflows/ci.yml";
  const write = (...jobs) =>
    writeFile(
      path.join(root, file),
      jobs.map((job) => `${job}:\n  runs-on: ubuntu-latest\n`).join(""),
    );
  const linesOf = async (bases = ["HEAD"]) => {
    const { findings } = await scanRepository({
      root,
      policy: POLICY,
      files: [file],
      bases,
    });
    return findings.map(({ line }) => line);
  };
  git("init", "-q");
  await mkdir(path.join(root, path.dirname(file)), { recursive: true });
  await write("a");
  assert.deepEqual(await linesOf(), [2], "a repository without a commit");

  git("add", "-A");
  git(
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "base",
  );
  assert.deepEqual(await linesOf(), []);
  await write("name", "a");
  assert.deepEqual(await linesOf(), [4]);
  assert.deepEqual(
    await linesOf(["HEAD", "HEAD"]),
    [4],
    "a finding that both sides of a merge hold excuses one line, not two",
  );

  assert.deepEqual(parseArguments(["--files", "--base", "HEAD", file]).bases, ["HEAD"]);
  assert.throws(() => parseArguments(["--base", "HEAD"]), /--base needs --files/u);
});

const EXCEPTION_REASON = "outside-limit: the vendor asks for it: https://example.com/issues/1";
const LABEL_WORKFLOW = { ".github/workflows/ci.yml": "steps:\n  - run: gh label create a\n" };
const withExceptions = (bannedLiteralExceptions) => ({
  ...LABEL_WORKFLOW,
  "automation.json": JSON.stringify({ checks: { ratchets: { bannedLiteralExceptions } } }),
});

for (const [name, exceptions, problem] of [
  [
    "a reason without a category",
    { "adhoc-gh-label-create": { ".github/workflows/ci.yml": "x" } },
    /adhoc-gh-label-create\.\.github\/workflows\/ci\.yml is "x", not "<category>: <why>/u,
  ],
  [
    "a reason that is no text",
    { "adhoc-gh-label-create": { ".github/workflows/ci.yml": 1 } },
    /ci\.yml is 1, not "<category>/u,
  ],
  ["paths that are no object", { "adhoc-gh-label-create": "x" }, /label-create is not an object/u],
  ["no object at all", ["x"], /bannedLiteralExceptions is not an object/u],
  ["an unknown rule", { "gh-label": {} }, /gh-label names no rule/u],
  ["the model rule", { "model-version": {} }, /model-version names no rule/u],
]) {
  test(`an exception with ${name} is refused, as the policy ratchets refuse it`, async (t) => {
    await assert.rejects(scanFixture(t, withExceptions(exceptions)), problem);
  });
}

test("a repository scan copies no findings of earlier files", async (t) => {
  const files = 64;
  const names = Array.from({ length: files }, (_, index) => `scripts/${100 + index}.sh`);
  const content = "git push --force origin main\n";
  const policy = { ...POLICY, rules: POLICY.rules.filter(({ id }) => id === "raw-git-push-force") };
  const { concat } = Array.prototype;
  let copied = 0;
  t.after(() => Object.defineProperty(Array.prototype, "concat", { value: concat }));
  Object.defineProperty(Array.prototype, "concat", {
    value(...given) {
      copied += this.length;
      return concat.apply(this, given);
    },
  });
  const findings = await scanFixture(
    t,
    Object.fromEntries(names.map((name) => [name, content])),
    policy,
  );
  assert.deepEqual(
    findings.map(({ file }) => file),
    names,
  );
  assert.equal(copied, 0);
});

test("a refused exception clears nothing at the base, and the valid ones beside it still count", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-refused-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...identity, "-c", "commit.gpgsign=false", ...args], {
      stdio: "pipe",
    });
  const file = ".github/workflows/ci.yml";
  const excepted = ".github/workflows/labels.yml";
  const refused = withExceptions({
    "adhoc-gh-label-create": { [file]: "x", [excepted]: EXCEPTION_REASON },
  });
  git("init", "-q");
  await writeFile(path.join(root, "automation.json"), refused["automation.json"]);
  git("add", "automation.json");
  git("commit", "-qm", "refused exception");
  await mkdir(path.join(root, path.dirname(file)), { recursive: true });
  await writeFile(path.join(root, file), refused[file]);
  await writeFile(path.join(root, excepted), refused[file]);
  const { findings } = await scanRepository({
    root,
    policy: POLICY,
    files: [file, excepted],
    bases: ["HEAD"],
  });
  assert.deepEqual(
    findings.map(({ rule, file: found }) => [rule, found]),
    [["adhoc-gh-label-create", file]],
  );
});

test("an exception in automation.json clears its rule in its file, with --base only once committed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-exception-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = ".github/workflows/ci.yml";
  const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...identity, "-c", "commit.gpgsign=false", ...args], {
      stdio: "pipe",
    });
  const rulesOf = async (bases) => {
    const { findings } = await scanRepository({ root, policy: POLICY, files: [file], bases });
    return findings.map(({ rule }) => rule);
  };
  git("init", "-q");
  git("commit", "-qm", "base", "--allow-empty");
  const bannedLiteralExceptions = { "floating-runner-latest": { [file]: EXCEPTION_REASON } };
  await writeFile(
    path.join(root, "automation.json"),
    JSON.stringify({ checks: { ratchets: { bannedLiteralExceptions } } }),
  );
  await mkdir(path.join(root, path.dirname(file)), { recursive: true });
  await writeFile(
    path.join(root, file),
    "runs-on: ubuntu-latest\nsteps:\n  - run: gh label create a\n",
  );
  const both = ["adhoc-gh-label-create", "floating-runner-latest"];
  assert.deepEqual(await rulesOf(["HEAD"]), both);
  assert.deepEqual(await rulesOf([]), ["adhoc-gh-label-create"]);
  git("add", "automation.json");
  git("commit", "-qm", "except");
  assert.deepEqual(await rulesOf(["HEAD"]), ["adhoc-gh-label-create"]);

  await writeFile(path.join(root, "automation.json"), "{ not json");
  assert.deepEqual(await rulesOf([]), both);
});

test("committed policy.json and model-version.json conform to policy.schema.json and reject invalid fixtures", async () => {
  const here = import.meta.dirname;
  const domainEnumsPath = path.resolve(here, "../../schemas/v1/domain-enums.schema.json");
  const schemaPath = path.join(here, "policy.schema.json");
  const modelVersionPath = path.join(here, "model-version.json");
  const [domainEnumsRaw, schemaRaw, policyRaw, modelVersionRaw] = await Promise.all([
    readFile(domainEnumsPath, "utf8"),
    readFile(schemaPath, "utf8"),
    readFile(DEFAULT_POLICY_PATH, "utf8"),
    readFile(modelVersionPath, "utf8"),
  ]);
  const ajv = new Ajv2020({ allErrors: false, strict: true, validateFormats: false });
  ajv.addSchema(JSON.parse(domainEnumsRaw));
  const validate = ajv.compile(JSON.parse(schemaRaw));

  const policy = JSON.parse(policyRaw);
  const modelVersion = JSON.parse(modelVersionRaw);
  assert.equal(policy.$schema, "./policy.schema.json");
  assert.equal(modelVersion.$schema, "./policy.schema.json");
  assert.equal(validate(policy), true, ajv.errorsText(validate.errors));
  assert.equal(validate(modelVersion), true, ajv.errorsText(validate.errors));

  const badFixtures = [
    { ...structuredClone(modelVersion), schemaVersion: 2 },
    { ...structuredClone(modelVersion), unexpected: true },
    { ...structuredClone(modelVersion), rules: [] },
    {
      ...structuredClone(modelVersion),
      rules: [{ ...structuredClone(modelVersion.rules[0]), id: "Not_Kebab" }],
    },
    {
      ...structuredClone(modelVersion),
      rules: [{ ...structuredClone(modelVersion.rules[0]), target: "filename" }],
    },
    {
      ...structuredClone(modelVersion),
      rules: [{ ...structuredClone(modelVersion.rules[0]), flags: "z" }],
    },
    {
      ...structuredClone(modelVersion),
      rules: [{ ...structuredClone(modelVersion.rules[0]), pathGlobs: [] }],
    },
    {
      ...structuredClone(modelVersion),
      rules: [{ ...structuredClone(modelVersion.rules[0]), extraField: "nope" }],
    },
  ];
  for (const fixture of badFixtures) {
    assert.equal(validate(fixture), false, `expected rejection for ${JSON.stringify(fixture)}`);
  }
});
