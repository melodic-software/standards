import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { checkFirstMentions, parseGlossary, slugify } from "./check-first-mention.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const GLOSSARY_PATH = path.join(REPO_ROOT, "standards/process/factory-glossary.md");
const REQUIRED_TERMS = [
  "Activity",
  "Conveyor",
  "Lane",
  "Leg",
  "Reconciler",
  "Slot",
  "Stage",
  "Sweep",
  "Token broker",
  "Trust root",
  "Unblock",
  "Verifier",
];

test("factory-glossary.md defines all twelve core terms with Avoid lines, lookup guidance, relationships, and flagged ambiguities", async () => {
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
