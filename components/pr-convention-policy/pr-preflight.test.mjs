import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { loadPrPolicy, main, runPrPreflight } from "./pr-preflight.mjs";

const CLI_PATH = path.join(import.meta.dirname, "pr-preflight.mjs");
const GOOD_BODY = readFileSync(
  path.join(import.meta.dirname, "fixtures", "good", "pr-body.md"),
  "utf8",
);

function captureIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write: (chunk) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

test("pr-preflight accepts a valid conventional PR title and body", async () => {
  const { io, read } = captureIo();
  const code = await main(
    ["--title", "feat(policy): add fast pr-preflight CLI", "--body", GOOD_BODY, "--json"],
    io,
  );
  assert.equal(code, 0);
  const parsed = JSON.parse(read().stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.findings, []);
});

test("pr-preflight flags negated closing keywords (including base form 'fix'), missing sections, and invalid titles", async () => {
  const policy = loadPrPolicy();
  const findings = runPrPreflight({
    title: "bad title",
    body: "## Summary\n\nThis does not close #42.\n\n## Fix\n\nDetails.\n",
    policy,
  });
  const rules = new Set(findings.map((item) => item.rule));
  assert.ok(rules.has("title-not-conventional"));
  assert.ok(rules.has("section-missing"));
  assert.ok(rules.has("negated-closing-keyword"));

  const fixFindings = runPrPreflight({
    title: "fix(policy): test base fix form",
    body: `This does not fix #42.\n\n${GOOD_BODY}`,
    policy,
  });
  assert.equal(
    fixFindings.some((item) => item.rule === "negated-closing-keyword"),
    true,
  );
});

test("pr-preflight ignores affirmative 'not only' before closing keywords", async () => {
  const policy = loadPrPolicy();
  const body = `Not only fixes #12, also updates docs.\n\n${GOOD_BODY}`;
  const findings = runPrPreflight({
    title: "fix(cli): handle affirmative not-only phrase",
    body,
    policy,
  });
  assert.equal(
    findings.some((item) => item.rule === "negated-closing-keyword"),
    false,
  );
});

test("pr-preflight supports --body-file and rejects mutually exclusive body flags", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-preflight-"));
  try {
    const bodyFile = path.join(dir, "body.md");
    writeFileSync(bodyFile, GOOD_BODY, "utf8");
    const ok = captureIo();
    assert.equal(
      await main(["--title", "chore(ci): verify body-file", "--body-file", bodyFile], ok.io),
      0,
    );
    assert.match(ok.read().stdout, /pr-preflight: ok/u);

    const bad = captureIo();
    assert.equal(
      await main(["--title", "chore: conflict", "--body", "x", "--body-file", bodyFile], bad.io),
      2,
    );
    assert.match(bad.read().stderr, /at most one/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pr-preflight CLI runs end-to-end", () => {
  const result = spawnSync(
    process.execPath,
    [CLI_PATH, "--title", "feat(policy): verify latency", "--body", GOOD_BODY, "--json"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);

  const start = performance.now();
  const policy = loadPrPolicy();
  const findings = runPrPreflight({
    title: "feat(policy): verify latency",
    body: GOOD_BODY,
    policy,
  });
  const elapsedMs = performance.now() - start;
  assert.deepEqual(findings, []);
  if (process.env.PREFLIGHT_BENCHMARK === "1") {
    assert.ok(elapsedMs < 100, `expected <100ms validation time, got ${elapsedMs.toFixed(1)}ms`);
  }
});

test("pr-preflight reports each negated closer once, sorted with the contract findings", () => {
  const negated = (reference, trigger) => ({
    rule: "negated-closing-keyword",
    field: "body",
    message: `Negated closing reference "${reference}" (trigger "${trigger}"); use a non-closing marker (Refs: #N) instead.`,
  });
  const findings = runPrPreflight({
    title: "bad title",
    body: [
      "This doesn\u2019t resolve #7, and never fixes org/repo#8.",
      "",
      "Not here. Closes #9",
      "",
      "not one two three four five closes #10",
      "",
      "This does not close: #11, fix #12",
      "",
      GOOD_BODY.replace("## Summary", "## Other"),
    ].join("\n"),
    policy: loadPrPolicy(),
  });
  assert.deepEqual(findings.slice(0, -1), [
    negated("close: #11", "not"),
    negated("fixes org/repo#8", "never"),
    negated("resolve #7", "doesn't"),
    { rule: "section-missing", field: "body", message: 'Missing a "## Summary" section.' },
  ]);
  assert.equal(findings.at(-1).rule, "title-not-conventional");
});

test("pr-preflight and the contract read a policy keyword's base form alike", () => {
  const policy = loadPrPolicy();
  const body = { ...policy.body, closingKeywords: ["Dispatches"] };
  const closingRules = (line) =>
    runPrPreflight({
      title: "fix(policy): share the closing pattern",
      body: `${line}\n\n${GOOD_BODY}`,
      policy: { ...policy, body },
    }).map((item) => item.rule);
  assert.deepEqual(closingRules("Dispatch #4"), []);
  assert.deepEqual(closingRules("This does not dispatch #4"), ["negated-closing-keyword"]);
});

test("pr-preflight help names every title option", async () => {
  const { io, read } = captureIo();
  assert.equal(await main(["--help"], io), 0);
  assert.match(read().stdout, /--title <title> \| --title-file <path>/u);
});
