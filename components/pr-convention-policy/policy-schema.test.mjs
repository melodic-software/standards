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
