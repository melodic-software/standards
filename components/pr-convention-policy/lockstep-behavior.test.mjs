import assert from "node:assert/strict";
import test from "node:test";

import { CLAUSE_DELIMITERS, checkPreflightBehavior, linkageMatrix } from "./lockstep-behavior.mjs";
import {
  checkCopies,
  parseCompositeNegation,
  parseCompositeNonClosing,
} from "./lockstep-drift.mjs";
import {
  assertOnlyBehavior,
  BOUNDED_SCAN_COMPOSITE_RUN,
  GOOD_COMPOSITE_RUN,
  goodTexts,
  mutate,
  negationData,
  POLICY,
} from "./lockstep-fixtures.mjs";

test("non-closing and negation parsers read the policy's values from the composite", () => {
  const expectedMarkers = POLICY.body.nonClosingMarkers.map((marker) => marker.toLowerCase());
  assert.deepEqual(parseCompositeNonClosing(GOOD_COMPOSITE_RUN, "gate").markers, expectedMarkers);
  const expectedNegation = negationData(POLICY.body.negatedClosers);
  assert.deepEqual(parseCompositeNegation(GOOD_COMPOSITE_RUN, "gate"), expectedNegation);
  assert.deepEqual(parseCompositeNegation(BOUNDED_SCAN_COMPOSITE_RUN, "gate"), expectedNegation);
});

test("the sample matrix covers every policy value, inside and just outside the window", () => {
  const matrix = linkageMatrix(POLICY);
  const lines = matrix.map(({ line }) => line);
  const { body } = POLICY;
  for (const term of [...body.closingKeywords, ...body.nonClosingMarkers, ...body.noIssueMarkers]) {
    assert.ok(
      lines.some((line) => line.includes(term)),
      term,
    );
  }
  const negated = matrix.filter(({ expect }) => expect.negated).map(({ expect }) => expect.negated);
  for (const word of body.negatedClosers.triggerWords) {
    assert.ok(negated.includes(word), word);
  }
  for (const suffix of body.negatedClosers.triggerSuffixes) {
    assert.ok(
      negated.some((word) => word.endsWith(suffix)),
      suffix,
    );
  }
  for (const delimiter of CLAUSE_DELIMITERS) {
    assert.ok(
      lines.some((line) => line.includes(`${delimiter} `)),
      delimiter,
    );
  }
  const firstTrigger = body.negatedClosers.triggerWords[0];
  const atEdge = matrix.filter(({ line }) => line.startsWith(`${firstTrigger} alpha `));
  assert.deepEqual(
    atEdge.map(({ expect }) => [expect.negated, expect.closing]),
    body.closingKeywords.flatMap(() => [
      [firstTrigger, false],
      [null, true],
    ]),
  );
});

test("a composite with the negation call removed is behavioral drift", () => {
  const errors = mutate(
    "gateRun",
    "    trigger = negation_trigger(line, start)\n",
    '    trigger = ""\n',
  );
  assertOnlyBehavior(errors, "gateRun", /should be negated by "not", got closing/);
});

test("a dropped non-closing marker is drift statically and behaviorally", () => {
  const gate = mutate("gateRun", "(refs|relates[ \\t]+to):", "(refs):");
  assert.equal(gate.length, 2, gate.join("; "));
  assert.match(
    gate[0],
    /^gate composite \(non-closing markers\): non-closing markers missing relates to/,
  );
  assert.match(
    gate[1],
    /^gate composite \(behavior\): .*"Relates to: #12" should be non-closing, got no linkage/,
  );
});

test("a declared marker policy does not name is static drift", () => {
  const errors = mutate("gateRun", "(refs|relates", "(refs|see|relates");
  assert.equal(errors.length, 1, errors.join("; "));
  assert.match(errors[0], /^gate composite \(non-closing markers\): .*unexpected see/);
});

test("a non-closing pattern that stops requiring its own line is behavioral drift", () => {
  const errors = mutate("gateRun", 'ref "[ \\t]*$"', 'ref ""');
  assertOnlyBehavior(
    errors,
    "gateRun",
    /"Refs: #12 and more" should be no linkage, got non-closing/,
  );
});

test("a policy marker the composite does not implement is drift statically and behaviorally", () => {
  const policy = structuredClone(POLICY);
  policy.body.nonClosingMarkers.push("Part of");
  const errors = checkCopies(policy, goodTexts());
  assert.equal(errors.length, 2, errors.join("; "));
  assert.match(errors[0], /^gate composite \(non-closing markers\): .*missing part of/);
  assert.match(errors[1], /^gate composite \(behavior\): .*"Part of: #12"/);
});

test("breaking how the composite reaches its verdict is behavioral drift", () => {
  const cases = [
    ["gateRun", "    words[count] = substr(tail, RSTART, RLENGTH)\n", "", /negated by/],
    [
      "gateRun",
      "  tail = substr(preceding, cut + 1)",
      "  tail = preceding",
      /"It is not\. Closes #12"/,
    ],
    [
      "gateRun",
      '  if (has_non_closing) print "non-closing"\n',
      "",
      /"Refs: #12" should be non-closing/,
    ],
    [
      "gateRun",
      "count - 4 : 1",
      "count - 5 : 1",
      /echo Closes #12" should be closing, got negated/,
    ],
    [
      "gateRun",
      "    lower = tolower(word)\n",
      "    lower = tolower(word)\n    if (lower ~ /^not$/) return word\n",
      /"This not only closes #12" should be closing/,
    ],
  ];
  for (const [copy, from, to, expected] of cases) {
    assertOnlyBehavior(mutate(copy, from, to), copy, expected);
  }
});

test("pr-preflight matches every behavioral linkage matrix vector in lockstep", () => {
  assert.doesNotThrow(() => checkPreflightBehavior(POLICY));
});

test("a composite that drops the SECTION_ALIASES fallback is behavioral drift", () => {
  const errors = mutate("gateRun", '"Fix=Changes"', '""');
  assertOnlyBehavior(
    errors,
    "gateRun",
    /SECTION_ALIASES unset: ## Changes .*should be accepted, got section-missing/,
  );
});

test("a composite that ignores explicit SECTION_ALIASES is behavioral drift", () => {
  const errors = mutate("gateRun", '("SECTION_ALIASES" in ENVIRON)', "0");
  assertOnlyBehavior(
    errors,
    "gateRun",
    /SECTION_ALIASES override.*\(alias for ## Fix\).*should be accepted, got section-missing/,
  );
});

test("a composite that accepts an empty aliased section is behavioral drift", () => {
  const errors = mutate(
    "gateRun",
    '    if (trim(content) != "") return\n',
    '    if (trim(content) != "" || candidate != name) return\n',
  );
  assertOnlyBehavior(
    errors,
    "gateRun",
    /empty ## Changes \(alias for ## Fix\).*should be section-empty, got accepted/,
  );
});

test("a composite that accepts a comment-only aliased section is behavioral drift", () => {
  const errors = mutate(
    "gateRun",
    "  masked[++line_count] = rendered",
    '  if (masked[line_count] == "## Changes" && line ~ /^<!--.*-->$/) rendered = line\n$&',
  );
  assertOnlyBehavior(
    errors,
    "gateRun",
    /SECTION_ALIASES policy: comment-only ## Changes .*should be section-empty, got accepted/,
  );
});
