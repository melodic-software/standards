import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  DEFAULT_POLICY_PATH,
  parseArguments,
  scanRepository,
  validatePolicy,
} from "./check-literal-bans.mjs";

const POLICY = validatePolicy(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));

test("canonical literal-ban policy declares all 15 rules with valid regexes", () => {
  assert.equal(POLICY.rules.length, 15);
  for (const rule of POLICY.rules) {
    assert.ok(rule.fixGuidance.length > 0);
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

test("all 15 literal-ban rules trigger on matching violations with root-cause guidance", async (t) => {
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
  });
  const rules = new Set(findings.map((item) => item.rule));
  assert.deepEqual(
    [...rules].sort((a, b) => a.localeCompare(b)),
    POLICY.rules.map((r) => r.id).sort((a, b) => a.localeCompare(b)),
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

test("inline literal-ban allow comment exempts the named rule only", async (t) => {
  const findings = await scanFixture(t, {
    ".github/workflows/ok.yml": `name: Ok
on: pull_request
jobs:
  check:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/cache@v6
      - run: |
          # literal-ban: allow workflow-shell-sleep bounded single backoff test
          sleep 1
          gh actions-lock --no-narrow --no-interactive
          git push --force-with-lease=feat:abc origin feat
`,
  });
  assert.deepEqual(findings, []);
});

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
          # literal-ban: allow workflow-shell-sleep bounded single backoff
          sleep "$ALLOWED_DELAY"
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
    [18, 19, 20, 21, 22, 23, 24, 25, 26],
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

test("model-version flags a model name with a version, also after a link in compact JSON, but not a link, an alias, a percentage, a poem, or an excluded path", async (t) => {
  const policyPath = path.join(import.meta.dirname, "model-version.json");
  const policy = validatePolicy(JSON.parse(await readFile(policyPath, "utf8")));
  const findings = await scanFixture(
    t,
    {
      "docs/page.md": `Use Opus 9 here.
"model": "claude-sonnet-9-1"
haiku9 is small.
[The guide](https://example.com/prompting-claude-opus-9) owns this.
Use opus for review, and best for security.
Sonnet 50% of the time, Haiku 49.5%. Sonnet 18, a haiku 5-7-5, Opus 27.
Opus 9 beats [this page](https://example.com/opus-9).
# Opus 9 in a heading
* Opus 9 in a list
{"docs":"https://example.com/a","model":"claude-opus-9-1"}
`,
      "CHANGELOG.md": "Opus 9\n",
      "docs/adr/0001-models.md": "Opus 9\n",
      "models.test.mjs": "Opus 9\n",
    },
    policy,
  );
  assert.deepEqual(
    findings.map((item) => `${item.file}:${item.line}:${item.rule}`),
    [1, 2, 3, 7, 8, 9, 10].map((line) => `docs/page.md:${line}:model-version`),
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
