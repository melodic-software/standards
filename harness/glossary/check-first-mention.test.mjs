import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  checkFirstMentions,
  lintGlossaryDocs,
  parseArguments,
  parseGlossary,
  slugify,
  validateGlossary,
} from "./check-first-mention.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const GLOSSARY_PATH = path.join(REPO_ROOT, "standards/process/automation-glossary.md");
const AUTONOMY_PATH = path.join(REPO_ROOT, "standards/process/autonomy-boundaries.md");
const RUNTIME_MATRIX_PATH = path.join(REPO_ROOT, "standards/engineering/runtime-matrix.md");
const CLI_PATH = path.join(import.meta.dirname, "check-first-mention.mjs");

const REQUIRED_TERMS = [
  "Activity",
  "Agent runner",
  "Autonomy tier",
  "Capability",
  "Capability tier",
  "Command label",
  "Configuration switch",
  "Control plane",
  "Control runner",
  "Event label",
  "Fleet daemon",
  "Harness problem",
  "Lane",
  "Leg",
  "Model routing catalog",
  "Orchestrator",
  "Partition",
  "Reconciler",
  "Shard",
  "Stage",
  "Suite",
  "Token broker",
  "Trust root",
  "Unblock",
  "Verifier",
  "Work-item",
];

const RETIRED_TERMS = ["Conveyor", "Slot", "Sweep"];

test("automation-glossary.md defines all 26 canonical terms, retires legacy terms, and extracts runtime matrix", async () => {
  const markdown = await readFile(GLOSSARY_PATH, "utf8");
  assert.match(markdown, /^## Lookup$/m);
  assert.match(markdown, /^## Relationships$/m);
  assert.match(markdown, /^## Flagged ambiguities$/m);
  assert.match(markdown, /Glossary candidates/);
  assert.doesNotMatch(markdown, /^## Normative org language and runtime matrix$/m);
  assert.doesNotMatch(
    markdown,
    /func-melo-broker-prod|repo_property_lanes_broker|bugbot-triage|Azure Function/u,
  );

  const entries = parseGlossary(markdown);
  const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const actualTerms = entries.map((entry) => entry.term);
  for (const retired of RETIRED_TERMS) {
    assert.equal(actualTerms.includes(retired), false, `retired term ${retired} still present`);
  }
  assert.deepEqual([...actualTerms].sort(byCodePoint), [...REQUIRED_TERMS].sort(byCodePoint));

  for (const entry of entries) {
    assert.ok(entry.definition.length > 0, `${entry.term} has a definition`);
    const sentences = entry.definition.split(/[.!?]+/).filter((part) => part.trim() !== "");
    assert.ok(
      sentences.length <= 2,
      `${entry.term} exceeds 2-sentence cap (${sentences.length} sentences)`,
    );
    assert.ok(entry.avoid.length > 0, `${entry.term} lists Avoid synonyms`);
    assert.equal(entry.anchor, slugify(entry.term));
  }

  const runtimeMatrix = await readFile(RUNTIME_MATRIX_PATH, "utf8");
  assert.match(runtimeMatrix, /TypeScript 7\.0\.2/u);
  assert.match(runtimeMatrix, /\.NET 11\.0\.1 GA/u);
});

test("autonomy-boundaries.md and runtime-matrix.md link first mentions cleanly", async () => {
  const [glossaryRaw, autonomyRaw, runtimeMatrixRaw] = await Promise.all([
    readFile(GLOSSARY_PATH, "utf8"),
    readFile(AUTONOMY_PATH, "utf8"),
    readFile(RUNTIME_MATRIX_PATH, "utf8"),
  ]);
  assert.doesNotMatch(autonomyRaw, /factory-glossary\.md|post-merge/u);
  const entries = parseGlossary(glossaryRaw);
  assert.deepEqual(checkFirstMentions(autonomyRaw, entries, "automation-glossary.md"), []);
  assert.deepEqual(checkFirstMentions(runtimeMatrixRaw, entries, "automation-glossary.md"), []);
});

test("checkFirstMentions passes when first mentions link to automation-glossary.md anchors", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Automation guide",
    "",
    "The [Capability](automation-glossary.md#capability) routes through each [Stage](automation-glossary.md#stage),",
    "and later references to Capability or Stage need no second link.",
    "The [Token broker](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#token-broker) validates claims.",
  ].join("\n");
  assert.deepEqual(checkFirstMentions(doc, entries), []);
});

test("checkFirstMentions flags unlinked first mentions and rejected Avoid synonyms", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Automation guide",
    "",
    "The Capability runs before [Capability](automation-glossary.md#capability) is linked.",
    "Do not call a token-service directly.",
    "```text",
    "token-service inside code fence is ignored",
    "```",
  ].join("\n");
  const findings = checkFirstMentions(doc, entries);
  assert.deepEqual(
    findings.map((finding) => [finding.kind, finding.term]),
    [
      ["unlinked-first-mention", "Capability"],
      ["rejected-synonym", "Token broker"],
    ],
  );
});

test("checkFirstMentions flags retired synonym upkeep and validates live Lane, Stage, and Leg links", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Live pipeline guide",
    "",
    "Each [Lane](automation-glossary.md#lane) runs its [Stage](automation-glossary.md#stage) through a credential [Leg](automation-glossary.md#leg)",
    "without relying on any bot-pipeline wrapper.",
  ].join("\n");
  const findings = checkFirstMentions(doc, entries);
  assert.deepEqual(
    findings.map((finding) => [finding.kind, finding.term, finding.synonym]),
    [["rejected-synonym", "Lane", "bot-pipeline"]],
  );
});

test("checkFirstMentions ignores inline code spans and fenced code blocks", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Notes",
    "",
    "Legacy script `retry-cron` is quoted in code.",
    "",
    "```bash",
    "# Capability and token-service inside code fence",
    "```",
  ].join("\n");
  assert.deepEqual(checkFirstMentions(doc, entries), []);
});

test("validateGlossary passes on standards/process/automation-glossary.md and catches structural defects", async () => {
  const markdown = await readFile(GLOSSARY_PATH, "utf8");
  const valid = validateGlossary(markdown);
  assert.deepEqual(valid.findings, []);
  assert.equal(valid.entries.length, REQUIRED_TERMS.length);

  const missingAvoid = markdown.replace("Avoid: action-unit, job-unit, task-step.\n", "");
  const invalid = validateGlossary(missingAvoid);
  assert.ok(
    invalid.findings.some(
      (item) => item.kind === "glossary-missing-avoid" && item.term === "Activity",
    ),
  );
});

test("CLI validates glossary and enforces first-mention links and Avoid synonyms on target docs", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "automation-glossary-cli-"));
  try {
    const goodDoc = path.join(dir, "good.md");
    const badDoc = path.join(dir, "bad.md");
    await writeFile(
      goodDoc,
      "The [Control plane](automation-glossary.md#control-plane) dispatches to a [Lane](automation-glossary.md#lane).\n",
    );
    await writeFile(badDoc, "The Control plane calls token-service directly.\n");

    const passRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", REPO_ROOT, "--glossary", GLOSSARY_PATH, goodDoc],
      { encoding: "utf8" },
    );
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /26 term\(s\) valid, 1 doc\(s\) checked, 0 findings/);

    const failRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", REPO_ROOT, "--glossary", GLOSSARY_PATH, "--json", badDoc],
      { encoding: "utf8" },
    );
    assert.equal(failRun.status, 1, failRun.stderr);
    const parsed = JSON.parse(failRun.stdout);
    assert.equal(parsed.ok, false);
    assert.deepEqual(
      parsed.findings.map((item) => [item.kind, item.term]),
      [
        ["unlinked-first-mention", "Control plane"],
        ["rejected-synonym", "Token broker"],
      ],
    );

    const advisoryRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", REPO_ROOT, "--glossary", GLOSSARY_PATH, "--mode", "advisory", badDoc],
      { encoding: "utf8" },
    );
    assert.equal(advisoryRun.status, 0, advisoryRun.stderr);

    const direct = await lintGlossaryDocs({
      root: REPO_ROOT,
      glossaryPath: GLOSSARY_PATH,
      files: [GLOSSARY_PATH, goodDoc],
    });
    assert.equal(direct.filesChecked, 1);
    assert.deepEqual(direct.findings, []);
    assert.throws(() => parseArguments(["--mode", "invalid"]), /--mode must be/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
