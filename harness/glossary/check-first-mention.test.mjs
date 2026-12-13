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
const GLOSSARY_PATH = path.join(REPO_ROOT, "standards/process/factory-glossary.md");
const CLI_PATH = path.join(import.meta.dirname, "check-first-mention.mjs");
const REQUIRED_TERMS = [
  "Activity",
  "Agent runner",
  "Control plane",
  "Control runner",
  "Conveyor",
  "Fleet daemon",
  "Lane",
  "Leg",
  "Orchestrator",
  "Partition",
  "Reconciler",
  "Slot",
  "Stage",
  "Sweep",
  "Token broker",
  "Trust root",
  "Unblock",
  "Verifier",
  "Work-item",
];

test("factory-glossary.md defines all core terms with Avoid lines, lookup guidance, relationships, and flagged ambiguities", async () => {
  const markdown = await readFile(GLOSSARY_PATH, "utf8");
  assert.match(markdown, /^## Lookup$/m);
  assert.match(markdown, /^## Relationships$/m);
  assert.match(markdown, /^## Flagged ambiguities$/m);
  assert.match(markdown, /Glossary candidates/);

  const entries = parseGlossary(markdown);
  const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(
    entries.map((entry) => entry.term).sort(byCodePoint),
    [...REQUIRED_TERMS].sort(byCodePoint),
  );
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
});

test("checkFirstMentions passes when first mentions link to factory-glossary.md anchors", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Factory guide",
    "",
    "The [Conveyor](factory-glossary.md#conveyor) feeds each [Slot](factory-glossary.md#slot),",
    "and later references to Conveyor or Slot need no second link.",
    "The [Token broker](https://github.com/melodic-software/standards/blob/main/standards/process/factory-glossary.md#token-broker) validates claims.",
  ].join("\n");
  assert.deepEqual(checkFirstMentions(doc, entries), []);
});

test("checkFirstMentions flags unlinked first mentions and rejected Avoid synonyms", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Factory guide",
    "",
    "The Conveyor runs before [Conveyor](factory-glossary.md#conveyor) is linked.",
    "Do not call a token-service directly.",
    "```text",
    "token-service inside code fence is ignored",
    "```",
  ].join("\n");
  const findings = checkFirstMentions(doc, entries);
  assert.deepEqual(
    findings.map((finding) => [finding.kind, finding.term]),
    [
      ["unlinked-first-mention", "Conveyor"],
      ["rejected-synonym", "Token broker"],
    ],
  );
});

test("checkFirstMentions flags retired upkeep synonym and validates live Lane, Stage, Leg, and Sweep links", async () => {
  const entries = parseGlossary(await readFile(GLOSSARY_PATH, "utf8"));
  const doc = [
    "# Live pipeline guide",
    "",
    "Each [Lane](factory-glossary.md#lane) runs its [Stage](factory-glossary.md#stage) through a credential [Leg](factory-glossary.md#leg),",
    "and post-merge [Sweep](factory-glossary.md#sweep) replaces legacy upkeep passes.",
  ].join("\n");
  const findings = checkFirstMentions(doc, entries);
  assert.deepEqual(
    findings.map((finding) => [finding.kind, finding.term, finding.synonym]),
    [["rejected-synonym", "Sweep", "upkeep"]],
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
    "# Conveyor and token-service inside code fence",
    "```",
  ].join("\n");
  assert.deepEqual(checkFirstMentions(doc, entries), []);
});

test("validateGlossary passes on standards/process/factory-glossary.md and catches structural defects", async () => {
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
  const dir = await mkdtemp(path.join(tmpdir(), "factory-glossary-cli-"));
  try {
    const goodDoc = path.join(dir, "good.md");
    const badDoc = path.join(dir, "bad.md");
    await writeFile(
      goodDoc,
      "The [Conveyor](factory-glossary.md#conveyor) dispatches to a [Lane](factory-glossary.md#lane).\n",
    );
    await writeFile(badDoc, "The Conveyor calls token-service directly.\n");

    const passRun = spawnSync(
      process.execPath,
      [CLI_PATH, "--root", REPO_ROOT, "--glossary", GLOSSARY_PATH, goodDoc],
      { encoding: "utf8" },
    );
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /19 term\(s\) valid, 1 doc\(s\) checked, 0 findings/);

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
        ["unlinked-first-mention", "Conveyor"],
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
