import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import {
  diffOutputs,
  loadInputs,
  OUTPUTS,
  renderAll,
  renderGuide,
  renderTemplate,
  validateInputs,
} from "./contract-docs.mjs";

const { policy, contract, issueFields } = await loadInputs();

function withBody(overrides) {
  return { ...policy, body: { ...policy.body, ...overrides } };
}

test("the committed records validate", () => {
  assert.deepEqual(validateInputs(policy), []);
});

const { negatedClosers } = policy.body;
const withClosers = (overrides) =>
  withBody({ negatedClosers: { ...negatedClosers, ...overrides } });
const REFUSED = {
  "a body without its markers": withBody({ nonClosingMarkers: undefined }),
  "a briefing without a line": withBody({ briefingMaxLines: 0 }),
  "an earlier version": { ...policy, schemaVersion: 1 },
  "no trigger suffix": withClosers({ triggerSuffixes: [] }),
  "two trigger suffixes": withClosers({ triggerSuffixes: ["n't", "nt"] }),
  "no affirmative phrase": withClosers({ affirmativePhrases: [] }),
  "two affirmative phrases": withClosers({ affirmativePhrases: ["not only", "not just"] }),
  "a word window above 50": withClosers({ wordWindow: 51 }),
  "a hold without its labels": {
    ...policy,
    lifecycle: { ...policy.lifecycle, holdAtCreation: { preferDraft: true } },
  },
};

test("policy.json follows its schema, which refuses each broken record", async () => {
  const schema = JSON.parse(
    await readFile(path.join(import.meta.dirname, "policy.schema.json"), "utf8"),
  );
  const isValid = new Ajv2020({ strict: true, validateFormats: false }).compile(schema);
  assert.ok(isValid(policy), JSON.stringify(isValid.errors));
  for (const [name, record] of Object.entries(REFUSED)) {
    assert.equal(isValid(record), false, name);
  }
});

test("sectionAliases targeting missing or declared sections are rejected", () => {
  const missingKeyErrors = validateInputs(withBody({ sectionAliases: { Missing: ["X"] } }));
  assert.equal(missingKeyErrors.length, 1);
  assert.match(missingKeyErrors[0], /is not in body\.requiredSections/u);

  const overlapErrors = validateInputs(withBody({ sectionAliases: { Fix: ["Related"] } }));
  assert.equal(overlapErrors.length, 1);
  assert.match(overlapErrors[0], /overlaps declared sections/u);
});

test("guidance keys that differ from requiredSections are rejected", () => {
  const errors = validateInputs(
    withBody({
      requiredSections: ["Summary", "Risk"],
      sectionAliases: undefined,
      sectionGuidance: { Summary: "s" },
    }),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /sectionGuidance keys \[Summary\] must equal .*\[Summary, Risk\]/);
});

test("a title type without a description is rejected", () => {
  const { test: _test, ...typeDescriptions } = policy.title.typeDescriptions;
  const errors = validateInputs({ ...policy, title: { ...policy.title, typeDescriptions } });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /title\.typeDescriptions keys .* must equal title\.allowedTypes/);
});

test("the guide describes each allowed title type on its own line", () => {
  const text = renderGuide(
    {
      ...policy,
      title: {
        allowedTypes: ["docs", "feat"],
        typeDescriptions: { docs: "Words only.", feat: "A new thing." },
        requireScope: false,
      },
    },
    contract,
  );
  assert.ok(text.includes("one of these:\n\n- `docs`: Words only.\n- `feat`: A new thing.\n\n"));
});

test("guidance in a different order than requiredSections is rejected", () => {
  const errors = validateInputs(
    withBody({
      requiredSections: ["A", "B"],
      sectionAliases: undefined,
      sectionGuidance: { B: "b", A: "a" },
    }),
  );
  assert.equal(errors.length, 1);
});

test("a policy that drops the steered no-issue marker is rejected", () => {
  const errors = validateInputs(withBody({ noIssueMarkers: ["No linked issue"] }));
  assert.deepEqual(errors, [
    'policy.json body.noIssueMarkers no longer accepts "No related issue"',
  ]);
});

test("a policy that drops the steered non-closing marker is rejected", () => {
  const errors = validateInputs(withBody({ nonClosingMarkers: ["Relates to"] }));
  assert.deepEqual(errors, ['policy.json body.nonClosingMarkers no longer accepts "Refs"']);
});

test("a section added to policy appears in the template with its guidance", () => {
  const text = renderTemplate(
    withBody({
      requiredSections: ["Summary", "Risk"],
      sectionGuidance: { Summary: "one line", Risk: "first\nsecond" },
      optionalSections: undefined,
      optionalSectionGuidance: undefined,
    }),
  );
  assert.ok(
    text.endsWith("## Summary\n\n<!-- one line -->\n\n## Risk\n\n<!--\nfirst\nsecond\n-->\n"),
  );
});

const aliasedSections = withBody({
  requiredSections: ["Summary", "Risk", "Notes"],
  sectionGuidance: { Summary: "Describe it.", Risk: "Assess it.", Notes: "Add context." },
  sectionAliases: { Summary: ["Overview"], Risk: ["Impact", "Trade-offs"], Notes: [] },
});

test("the template keeps section aliases inside their canonical headings' comments", () => {
  const text = renderTemplate(aliasedSections);
  assert.ok(text.includes("## Summary\n\n<!-- Describe it. Accepted alias: ## Overview. -->"));
  assert.ok(
    text.includes("## Risk\n\n<!-- Assess it. Accepted aliases: ## Impact, ## Trade-offs. -->"),
  );
  assert.ok(text.includes("## Notes\n\n<!-- Add context. -->"));
  assert.doesNotMatch(text, /—/u);
});

test("the guide lists each section's accepted heading aliases as code", () => {
  const text = renderGuide(aliasedSections, contract);
  assert.ok(text.includes("### Summary\n\nDescribe it. Accepted heading alias: `## Overview`.\n"));
  assert.ok(
    text.includes(
      "### Risk\n\nAssess it. Accepted heading aliases: `## Impact`, `## Trade-offs`.\n",
    ),
  );
  assert.ok(text.includes("### Notes\n\nAdd context.\n"));
  assert.doesNotMatch(text, /—/u);
});

test("omitting sectionAliases leaves the template and guide free of alias guidance", () => {
  const withoutAliases = withBody({ sectionAliases: undefined });
  for (const text of [renderTemplate(withoutAliases), renderGuide(withoutAliases, contract)]) {
    assert.doesNotMatch(text, /Accepted (?:heading )?alias/u);
  }
});

test("optionalSectionGuidance keys must equal optionalSections and stay disjoint from requiredSections", () => {
  const mismatch = validateInputs(
    withBody({
      optionalSections: ["Loosened checks", "Follow-ups"],
      optionalSectionGuidance: { "Loosened checks": "why" },
    }),
  );
  assert.equal(mismatch.length, 1);
  assert.match(mismatch[0], /optionalSectionGuidance keys/);

  const overlap = validateInputs(
    withBody({ optionalSections: ["Summary"], optionalSectionGuidance: { Summary: "dup" } }),
  );
  assert.equal(overlap.length, 1);
  assert.match(overlap[0], /overlaps body\.requiredSections/);
});

test("rendered template keeps conditional sections inside HTML comments so required headings stay exact", () => {
  const text = renderTemplate(policy);
  assert.match(text, /target <=40 lines/);
  assert.match(text, /## Loosened checks/);
  assert.match(text, /## Follow-ups/);
  assert.match(text, /## Not verified/);
  assert.match(
    text,
    /Full rules: https:\/\/github\.com\/melodic-software\/standards\/blob\/main\/standards\/process\/filing-prs-and-issues\.md/,
  );
  assert.doesNotMatch(text, /—/);
  const uncommented = text.replace(/<!--[\s\S]*?-->/g, "");
  assert.doesNotMatch(uncommented, /Closes #/);
  const headings = [...uncommented.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(headings, policy.body.requiredSections);
});

test("the guide gives each typed form its gh --type flag and each untyped one none", () => {
  const text = renderGuide(policy, contract);
  assert.match(text, /\| Bug Report \| `--type Bug` \| `bug-report.yml` \|/);
  assert.match(
    text,
    /\| Agent-Ready Work Item \| no `--type`: triage sets it \| `agent-ready.yml` \|/,
  );
  assert.match(text, /\| Decomposed work item \| set by its publisher \| none \|/);
});

test("the guide marks required and optional issue fields", () => {
  const text = renderGuide(policy, contract);
  assert.match(text, /- `Steps to reproduce` \(required\): /);
  assert.match(text, /- `Environment` \(optional\): /);
});

test("check passes on the committed copies", async () => {
  assert.deepEqual(await diffOutputs(renderAll(policy, contract, issueFields)), []);
});

test("check reports a hand-edited and a missing copy", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "contract-docs-"));
  try {
    const outputs = renderAll(policy, contract, issueFields);
    await mkdir(path.join(root, path.dirname(OUTPUTS.template)), { recursive: true });
    await writeFile(path.join(root, OUTPUTS.template), `${outputs[OUTPUTS.template]}edited\n`);
    const drift = await diffOutputs(outputs, root);
    assert.deepEqual(drift, [
      `${OUTPUTS.template}: differs from what the records generate`,
      `${OUTPUTS.guide}: missing`,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
