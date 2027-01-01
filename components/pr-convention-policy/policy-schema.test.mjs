import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { loadInputs } from "./contract-docs.mjs";

const { policy } = await loadInputs();

function withBody(overrides) {
  return { ...policy, body: { ...policy.body, ...overrides } };
}

const [state] = policy.states;
const { id: _id, ...stateWithoutId } = state;
const withLine = (line) =>
  withBody({ sectionLines: { ...policy.body.sectionLines, Summary: [line] } });

const { negatedClosers } = policy.body;
const withClosers = (overrides) =>
  withBody({ negatedClosers: { ...negatedClosers, ...overrides } });
const { evidence } = policy;
const REFUSED = {
  "no record of evidence": { ...policy, evidence: undefined },
  "a pattern that Go cannot compile": {
    ...policy,
    evidence: { ...evidence, wrongPlaces: [{ rule: "Never.", patterns: ["(?!v)tmp"] }] },
  },
  "evidence without a place for issues": {
    ...policy,
    evidence: { ...evidence, places: { pullRequest: evidence.places.pullRequest } },
  },
  "a body without its markers": withBody({ nonClosingMarkers: undefined }),
  "a marker that links an issue without closing it": withBody({ nonClosingMarkers: ["See"] }),
  "a marker for a missing issue": withBody({ noIssueMarkers: ["None"] }),
  "a second heading for a section": withBody({ sectionAliases: { Summary: ["Overview"] } }),
  "a line without a label or a description": withLine({ missing: "Unknown" }),
  "a line that closes its comment": withLine({ description: "x -->" }),
  "a labeled line without an id": withLine({ label: "Why" }),
  "an id of a line without a label": withLine({ id: "why", description: "Why." }),
  "an id that is not in lower case with hyphens": withLine({ id: "Why not", label: "Why not" }),
  "a body without the ids of its sections": withBody({ sectionIds: undefined }),
  "a section id in upper case": withBody({ sectionIds: { Summary: "Summary" } }),
  "no states": { ...policy, states: undefined },
  "a state without an id": { ...policy, states: [stateWithoutId] },
  "a state without its kind": { ...policy, states: [{ ...state, isAnswer: undefined }] },
  "no refused words": { ...policy, refusedWords: undefined },
  "a briefing without a line": withBody({ briefingMaxLines: 0 }),
  "an earlier version": { ...policy, schemaVersion: 1 },
  "no trigger suffix": withClosers({ triggerSuffixes: [] }),
  "no affirmative phrase": withClosers({ affirmativePhrases: [] }),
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
