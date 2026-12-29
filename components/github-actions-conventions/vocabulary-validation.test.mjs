import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { ConfigurationError, validateVocabulary } from "./vocabulary-validation.mjs";

const BASE = JSON.parse(await readFile(path.join(import.meta.dirname, "vocabulary.json"), "utf8"));

function refuses(mutate, message) {
  const vocabulary = structuredClone(BASE);
  mutate(vocabulary);
  assert.throws(
    () => validateVocabulary(vocabulary, "words"),
    (error) => error instanceof ConfigurationError && message.test(error.message),
    String(message),
  );
}

test("a lifecycle phase may be listed only once", () => {
  refuses((vocabulary) => {
    for (const field of ["lifecyclePhases", "stages"]) {
      vocabulary[field]?.push({ ...vocabulary[field][0], purpose: "Repeat the first phase." });
    }
  }, /^words lists a lifecycle phase twice$/u);
});

test("each lifecycle phase needs its functions", () => {
  refuses((vocabulary) => {
    delete vocabulary.functions.pr;
  }, /^words functions must be keyed by .*\(missing \["pr"\], unknown \[\]\)$/u);
});

test("a capability is unique, starts with a verb and carries no other prefix", () => {
  const [first] = BASE.capabilities;
  const verb = BASE.verbs[0];
  const addsCapability = (name) => (vocabulary) => {
    vocabulary.capabilities.push({ ...first, name });
  };
  refuses((vocabulary) => {
    vocabulary.capabilities.push({ ...first, purpose: "Repeat the first capability." });
  }, /^words lists a capability twice$/u);
  refuses(addsCapability(`on-${verb}`), /must not use the consumer trigger prefix on-$/u);
  refuses(addsCapability("pr-review"), /must not start with lifecycle phase prefix pr$/u);
  refuses(
    addsCapability("zebra-review"),
    /capability zebra-review does not start with an accepted verb$/u,
  );
});

test("an app name must match the pattern of the apps", () => {
  refuses((vocabulary) => {
    vocabulary.apps.pattern = "^never-this-name$";
  }, /^words app \S+ does not match apps\.pattern$/u);
});
