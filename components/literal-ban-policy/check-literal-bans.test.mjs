import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { DEFAULT_POLICY_PATH, scanRepository, validatePolicy } from "./check-literal-bans.mjs";

const POLICY = validatePolicy(JSON.parse(await readFile(DEFAULT_POLICY_PATH, "utf8")));

test("canonical literal-ban policy declares all 12 rules with valid regexes", () => {
  assert.equal(POLICY.rules.length, 12);
  for (const rule of POLICY.rules) {
    assert.ok(rule.fixGuidance.length > 0);
    assert.ok(rule.sourceStandard.length > 0);
  }
});

test("all 12 literal-ban rules trigger on matching violations with root-cause guidance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-bad-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await mkdir(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    await mkdir(path.join(root, ".github", "scripts"), { recursive: true });

    await writeFile(
      path.join(root, ".github", "workflows", "bad.yml"),
      `name: Bad
on: pull_request
jobs:
  check:
    runs-on: ubuntu-latest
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
    );
    await writeFile(
      path.join(root, ".github", "ISSUE_TEMPLATE", "task.yml"),
      `name: Task
labels:
  - agent-ready
body:
  - type: textarea
    attributes:
      placeholder: _No response_
`,
    );
    await writeFile(path.join(root, ".github", "scripts", "runner-v2.mjs"), "export {};\n");

    const { findings } = await scanRepository({ root, policy: POLICY, useGit: false });
    const rules = new Set(findings.map((item) => item.rule));
    assert.deepEqual(
      [...rules].sort((a, b) => a.localeCompare(b)),
      POLICY.rules.map((r) => r.id).sort((a, b) => a.localeCompare(b)),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("globstar matchers cover composite actions and nested scripts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-globstar-"));
  try {
    await mkdir(path.join(root, ".github", "actions", "cache-step"), { recursive: true });
    await mkdir(path.join(root, "scripts", "nested", "group"), { recursive: true });
    await mkdir(path.join(root, ".github", "scripts", "area"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "actions", "cache-step", "action.yml"),
      `name: Cache Step\nruns:\n  using: composite\n  steps:\n    - uses: actions/cache@v4\n`,
    );
    await writeFile(
      path.join(root, "scripts", "nested", "group", "deploy.sh"),
      `#!/usr/bin/env bash\ngit push --force origin main\n`,
    );
    await writeFile(
      path.join(root, ".github", "scripts", "area", "labels.sh"),
      `#!/usr/bin/env bash\ngh label create temp\n`,
    );
    const { findings } = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.deepEqual(
      findings.map((item) => `${item.file}:${item.rule}`).sort((a, b) => a.localeCompare(b)),
      [
        ".github/actions/cache-step/action.yml:actions-cache-downgrade",
        ".github/scripts/area/labels.sh:adhoc-gh-label-create",
        "scripts/nested/group/deploy.sh:raw-git-push-force",
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("inline literal-ban allow comment exempts the named rule only", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-allow-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "workflows", "ok.yml"),
      `name: Ok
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
    );
    const { findings } = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.deepEqual(findings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow-shell-sleep catches variable, arithmetic, quoted, and infinity forms without prose false positives", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-sleep-"));
  try {
    await mkdir(path.join(root, ".github", "workflows"), { recursive: true });
    await writeFile(
      path.join(root, ".github", "workflows", "sleep-cases.yml"),
      `name: Avoid sleep in workflows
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
    );

    const { findings } = await scanRepository({ root, policy: POLICY, useGit: false });
    const sleepFindings = findings.filter((item) => item.rule === "workflow-shell-sleep");
    assert.deepEqual(
      sleepFindings.map((item) => item.line),
      [18, 19, 20, 21, 22, 23, 24, 25, 26],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("raw-git-push-force excludes JSONL corpus files while still catching scripts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-jsonl-"));
  try {
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await mkdir(path.join(root, ".github", "scripts", "fixtures"), { recursive: true });

    await writeFile(
      path.join(root, "scripts", "corpus.jsonl"),
      `{"cmd":"git push --force origin main"}\n{"cmd":"git push -f origin feat"}\n`,
    );
    await writeFile(
      path.join(root, ".github", "scripts", "fixtures", "trace.jsonl"),
      `{"text":"git push --force origin main"}\n`,
    );
    await writeFile(
      path.join(root, "scripts", "push.sh"),
      `#!/usr/bin/env bash\ngit push --force origin feat\n`,
    );

    const { findings } = await scanRepository({ root, policy: POLICY, useGit: false });
    assert.deepEqual(
      findings.map((item) => `${item.file}:${item.rule}`),
      ["scripts/push.sh:raw-git-push-force"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

test("model-version flags a model name with a version, also after a link in compact JSON, but not a link, an alias, a percentage, a poem, or an excluded path", async () => {
  const policyPath = path.join(import.meta.dirname, "model-version.json");
  const policy = validatePolicy(JSON.parse(await readFile(policyPath, "utf8")));
  const root = await mkdtemp(path.join(tmpdir(), "literal-ban-model-"));
  try {
    await mkdir(path.join(root, "docs", "adr"), { recursive: true });
    await writeFile(
      path.join(root, "docs", "page.md"),
      `Use Opus 9 here.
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
    );
    for (const rel of ["CHANGELOG.md", "docs/adr/0001-models.md", "models.test.mjs"]) {
      await writeFile(path.join(root, rel), "Opus 9\n");
    }
    const { findings } = await scanRepository({ root, policy, useGit: false });
    assert.deepEqual(
      findings.map((item) => `${item.file}:${item.line}:${item.rule}`),
      [1, 2, 3, 7, 8, 9, 10].map((line) => `docs/page.md:${line}:model-version`),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
