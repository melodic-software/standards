import assert from "node:assert/strict";
import test from "node:test";

import {
  assertCompositeVerdictReads,
  checkCopies,
  checkPinnedComposite,
} from "./lockstep-drift.mjs";
import {
  assertOnlyBehavior,
  BOUNDED_SCAN_COMPOSITE_RUN,
  GOOD_COMPOSITE_ACTION,
  GOOD_COMPOSITE_RUN,
  goodTexts,
  LITERAL_REF_COMPOSITE_RUN,
  mutate,
  POLICY,
  SINGLE_LOOP_COMPOSITE_RUN,
} from "./lockstep-fixtures.mjs";

const LEGACY_FOUR_SECTION_POLICY = {
  ...POLICY,
  body: {
    ...POLICY.body,
    requiredSections: [...POLICY.body.requiredSections, "Related"],
    optionalSections: POLICY.body.optionalSections.filter((name) => name !== "Related"),
    sectionAliases: {},
  },
};

const checkConsumerPin = (runSh, policy = POLICY) =>
  checkPinnedComposite(policy, "provisioning", "d".repeat(40), runSh, GOOD_COMPOSITE_ACTION);

function assertRunDrift(run, from, to, prefix, expected) {
  const gateRun = run.replace(from, to);
  assert.notEqual(gateRun, run, `mutation did not apply: ${from}`);
  const errors = checkCopies(LEGACY_FOUR_SECTION_POLICY, { ...goodTexts(), gateRun });
  assert.ok(
    errors.some((e) => e.startsWith(prefix) && expected.test(e)),
    `${from}: ${errors.join("; ")}`,
  );
}

test("a composite at a consumer pin passes when it matches policy", () => {
  assert.deepEqual(checkConsumerPin(GOOD_COMPOSITE_RUN), []);
});

test("legacy four-section composite pins fail live policy with zero transitional residue", () => {
  for (const legacyRun of [
    LITERAL_REF_COMPOSITE_RUN,
    BOUNDED_SCAN_COMPOSITE_RUN,
    SINGLE_LOOP_COMPOSITE_RUN,
  ]) {
    const errors = checkConsumerPin(legacyRun);
    assert.ok(
      errors.some((e) =>
        /section list \[Summary, Fix, Verification, Related\] != policy \[Summary, Fix, Verification\]/.test(
          e,
        ),
      ),
      errors.join("; "),
    );
    assert.ok(
      errors.some((e) => /## Changes \(alias for ## Fix\)/.test(e)),
      errors.join("; "),
    );
  }
});

test("a composite pin that still inlines the #N reference passes its matching policy", () => {
  assert.deepEqual(checkConsumerPin(LITERAL_REF_COMPOSITE_RUN, LEGACY_FOUR_SECTION_POLICY), []);
});

test("a composite pin with the bounded negation scan passes its matching policy", () => {
  assert.deepEqual(checkConsumerPin(BOUNDED_SCAN_COMPOSITE_RUN, LEGACY_FOUR_SECTION_POLICY), []);
  assert.deepEqual(
    checkCopies(LEGACY_FOUR_SECTION_POLICY, {
      ...goodTexts(),
      gateRun: BOUNDED_SCAN_COMPOSITE_RUN,
      orgTemplate: `${goodTexts().orgTemplate}\n## Related\n`,
    }),
    [],
  );
});

test("a composite with one report loop and a case per kind passes its matching policy", () => {
  assert.deepEqual(
    checkCopies(LEGACY_FOUR_SECTION_POLICY, {
      ...goodTexts(),
      gateRun: SINGLE_LOOP_COMPOSITE_RUN,
      orgTemplate: `${goodTexts().orgTemplate}\n## Related\n`,
    }),
    [],
  );
});

test("a single-loop composite that adds guidance to the empty-section error passes its matching policy", () => {
  const guided = SINGLE_LOOP_COMPOSITE_RUN.replace(
    'section is empty.") ;;',
    'section is empty. $(section_guidance "$text")") ;;',
  );
  assert.notEqual(guided, SINGLE_LOOP_COMPOSITE_RUN);
  assert.deepEqual(
    checkCopies(LEGACY_FOUR_SECTION_POLICY, {
      ...goodTexts(),
      gateRun: guided,
      orgTemplate: `${goodTexts().orgTemplate}\n## Related\n`,
    }),
    [],
  );
});

test("a single-loop composite that stops acting on the report is drift", () => {
  for (const [from, to, expected] of [
    [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash parameter expansion, not a JS placeholder
      '      negated) negated_quoted+="${negated_quoted:+, }',
      '      negated) : "',
      /a `negated` report is a linkage error/,
    ],
    [
      '    esac\n  done <"$analysis"',
      "    esac\n  done </dev/null",
      /a missing or empty section report/,
    ],
    [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash parameter expansion, not a JS placeholder
      'section-empty) linkage_errors+=("The \\"## ${text}\\" section is empty.") ;;',
      "section-empty) : ;;",
      /a missing or empty section report/,
    ],
    [
      "grep -qxE 'closing|non-closing|no-issue'",
      "grep -qxE 'closing|no-issue'",
      /a `non-closing` report satisfies linkage/,
    ],
    ["jq -r .body <", "jq -r .title <", /the PR body is written to the analyzer's input/],
  ]) {
    assertRunDrift(SINGLE_LOOP_COMPOSITE_RUN, from, to, "gate composite (verdict): ", expected);
  }
});

test("a linkage check in its own module still has to read the PR body", () => {
  const call = 'evaluate_pr_linkage "$pr_author" "$scratch" "$pr_response"\n';
  const modular = `${SINGLE_LOOP_COMPOSITE_RUN.replace(
    'analysis="$scratch/analysis.txt"\n  analyze_body <"$scratch/body.txt"',
    `analysis="\${scratch_dir}/analysis.txt"\n  analyze_body <"\${scratch_dir}/body.txt"`,
  ).replace('negated_quoted=""\n', 'negated_quoted="" kind text trigger\n')}\n${call}`;
  assert.doesNotThrow(() => assertCompositeVerdictReads(modular, "gate"));
  for (const [from, to, expected] of [
    [call, "", /gets the directory that holds the analyzer's input/],
    [call, call.replace("$scratch", "$other"), /gets the directory/],
    ["{scratch_dir}/body.txt", "{other}/body.txt", /analyze_body writes the report/],
  ]) {
    assert.ok(modular.includes(from), from);
    assert.throws(() => assertCompositeVerdictReads(modular.replace(from, to), "gate"), expected);
  }
});

test("a bounded-scan composite that drifts from its static anchors is drift", () => {
  for (const [from, to, expected] of [
    [
      "++seen == 5) break",
      "++seen == 4) break",
      /negated-closer rule wordWindow is 4, policy says 5/,
    ],
    ['ch == ";" || ch == ",") break', 'ch == ";") break', /^gate composite \(behavior\): /],
    [
      "tail = substr(line, start, keyword_index - start)",
      "tail = substr(line, 1, keyword_index - 1)",
      /negation_trigger's window/,
    ],
    [
      'gsub(closing_regex, "\\n&\\n", marked)',
      'gsub(non_closing_regex, "\\n&\\n", marked)',
      /match expressions not found/,
    ],
    ["marked = lower\n", "marked = line\n", /match expressions not found/],
  ]) {
    assertRunDrift(BOUNDED_SCAN_COMPOSITE_RUN, from, to, "gate composite", expected);
  }
});

test("an issue-ref-pattern composite that loses its default is drift", () => {
  for (const [from, to] of [
    [/^DEFAULT_ISSUE_REF_PATTERN=.*$/m, "DEFAULT_ISSUE_REF_PATTERN="],
    ["export ISSUE_REF_PATTERN DEFAULT_ISSUE_REF_PATTERN", "export DEFAULT_ISSUE_REF_PATTERN"],
  ]) {
    const errors = mutate("gateRun", from, to);
    assert.deepEqual(errors, [
      "gate composite: run.sh reads ISSUE_REF_PATTERN but does not declare and export DEFAULT_ISSUE_REF_PATTERN as its fallback",
    ]);
    const pinned = checkConsumerPin(GOOD_COMPOSITE_RUN.replace(from, to));
    assert.equal(pinned.length, 1, pinned.join("; "));
    assert.match(pinned[0], /^caller provisioning pin ddddddd: .*DEFAULT_ISSUE_REF_PATTERN/);
  }
});

test("an issue-ref-pattern default that drops the #N grammar is drift", () => {
  const errors = mutate(
    "gateRun",
    "DEFAULT_ISSUE_REF_PATTERN='([a-z0-9_.-]+/[a-z0-9_.-]+)?#[0-9]+'",
    "DEFAULT_ISSUE_REF_PATTERN='[a-z]+-[0-9]+'",
  );
  assert.ok(
    errors.some((e) => e.startsWith("gate composite (enforcement patterns): ")),
    errors.join("; "),
  );
  assert.ok(
    errors.some((e) => e.startsWith("gate composite (behavior): ")),
    errors.join("; "),
  );
});

test("the default closing scan losing its optional colon is drift", () => {
  const errors = mutate("gateRun", ': "[ \\t]*:?[ \\t]*"', ': "[ \\t]+"');
  assertOnlyBehavior(errors, "gateRun", /should be closing, got no linkage/);
});

test("an action.yml issue-ref-pattern default that differs from run.sh is drift", () => {
  const errors = mutate(
    "gateAction",
    "default: '([a-z0-9_.-]+/[a-z0-9_.-]+)?#[0-9]+'",
    "default: '#[0-9]+'",
  );
  assert.equal(errors.length, 1, errors.join("; "));
  assert.match(errors[0], /^gate composite: action\.yml's .*differs from run\.sh/);
});

test("a composite pin predating the security type is drift at that pin", () => {
  const errors = checkPinnedComposite(
    POLICY,
    "provisioning",
    "e".repeat(40),
    GOOD_COMPOSITE_RUN,
    GOOD_COMPOSITE_ACTION.replace(",security", ""),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /caller provisioning pin eeeeeee/);
  assert.match(errors[0], /missing security/);
});
