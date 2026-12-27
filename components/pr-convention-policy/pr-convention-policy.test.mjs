import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { GITHUB_CLOSING_KEYWORDS } from "./lockstep-behavior.mjs";
import {
  ConfigurationError,
  parseArguments,
  parseUniqueJson,
  stripRenderedHtmlComments,
  validateBody,
  validatePolicy,
  validatePullRequest,
  validateTitle,
} from "./pr-convention-policy.mjs";

const MODULE_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const POLICY = validatePolicy(
  parseUniqueJson(
    await readFile(path.join(MODULE_DIRECTORY, "policy.json"), "utf8"),
    "policy.json",
  ),
);

function rules(findings) {
  return findings.map((item) => `${item.field}:${item.rule}`).sort();
}

test("policy schema accepts the canonical policy and rejects drift", () => {
  assert.deepEqual(POLICY.title.allowedTypes.includes("security"), true);
  assert.throws(
    () =>
      validatePolicy({ schemaVersion: 1, title: { allowedTypes: ["feat"], requireScope: false } }),
    ConfigurationError,
  );
  const { nonClosingMarkers, negatedClosers, ...versionOneBody } = POLICY.body;
  assert.ok(nonClosingMarkers.length > 0 && negatedClosers.wordWindow > 0);
  assert.throws(
    () => validatePolicy({ ...POLICY, schemaVersion: 1, body: versionOneBody }),
    ConfigurationError,
  );
  assert.throws(
    () => validatePolicy({ ...POLICY, body: versionOneBody }),
    /body must have required property 'nonClosingMarkers'/,
  );
  for (const [field, values] of [
    ["affirmativePhrases", [[], ["not only", "not just"]]],
    ["triggerSuffixes", [[], ["n't", "nt"]]],
  ]) {
    for (const value of values) {
      const body = { ...POLICY.body, negatedClosers: { ...negatedClosers, [field]: value } };
      assert.throws(
        () => validatePolicy({ ...POLICY, body }),
        new RegExp(`${field} must NOT have`),
      );
    }
  }
  const wide = { ...POLICY.body, negatedClosers: { ...negatedClosers, wordWindow: 51 } };
  assert.throws(() => validatePolicy({ ...POLICY, body: wide }), /wordWindow must be <= 50/);
});

test("canonical requiredSections mirror the enforced pr-issue-linkage contract", () => {
  assert.deepEqual(POLICY.body.requiredSections, ["Summary", "Fix", "Verification"]);
  assert.deepEqual(POLICY.body.sectionAliases, { Fix: ["Changes"] });
});

test("command-line parsing requires a title", () => {
  assert.deepEqual(parseArguments(["--title", "feat: add policy", "--json"]), {
    title: "feat: add policy",
    body: "",
    policyPath: path.join(MODULE_DIRECTORY, "policy.json"),
    json: true,
  });
  assert.throws(() => parseArguments(["--json"]), ConfigurationError);
});

test("title validation accepts conventional commits with allowed types and Revert titles", () => {
  assert.deepEqual(rules(validateTitle("feat(scope): add policy", POLICY)), []);
  assert.deepEqual(rules(validateTitle("security: pin dependency", POLICY)), []);
  assert.deepEqual(rules(validateTitle("fix!: break api", POLICY)), []);
  assert.deepEqual(rules(validateTitle('Revert "feat: add policy"', POLICY)), []);
  assert.deepEqual(rules(validateTitle('Revert "fix(ci): rollback" (#42)', POLICY)), []);
});

test("title validation rejects empty and non-conforming titles", () => {
  assert.deepEqual(rules(validateTitle("", POLICY)), ["title:title-empty"]);
  assert.deepEqual(rules(validateTitle("feature: wrong type token", POLICY)), [
    "title:title-not-conventional",
  ]);
  assert.deepEqual(rules(validateTitle('Revert ""', POLICY)), ["title:title-not-conventional"]);
  assert.deepEqual(rules(validateTitle('Revert "   "', POLICY)), ["title:title-not-conventional"]);
});

const FULL_SECTIONS = `## Summary
Aligns the policy with the enforced contract.

## Fix
Update the section list.

## Verification
node --test passes.

## Related
- standards#171`;

const closing = (rest) => `Closes #173\n\n${rest}`;

test("body validation requires every policy section and a closing keyword", () => {
  const good = closing(FULL_SECTIONS);
  assert.deepEqual(rules(validateBody(good, POLICY)), []);

  const noIssue = `No linked issue

${FULL_SECTIONS}`;
  assert.deepEqual(rules(validateBody(noIssue, POLICY)), []);

  const missingAllSections = "Closes #173";
  assert.deepEqual(rules(validateBody(missingAllSections, POLICY)), [
    "body:section-missing",
    "body:section-missing",
    "body:section-missing",
  ]);

  const omittingOptionalRelated = closing(`## Summary
Aligns the policy.

## Fix
Update the list.

## Verification
node --test passes.`);
  assert.deepEqual(rules(validateBody(omittingOptionalRelated, POLICY)), []);

  const changesHeading = closing(`## Summary
Aligns the policy.

## Changes
Update the list.

## Verification
node --test passes.`);
  assert.deepEqual(rules(validateBody(changesHeading, POLICY)), []);

  const emptyChangesHeading = closing(`## Summary
Aligns the policy.

## Changes

## Verification
node --test passes.`);
  assert.deepEqual(rules(validateBody(emptyChangesHeading, POLICY)), ["body:section-empty"]);

  const emptyRelated = closing(FULL_SECTIONS.replace("- standards#171", ""));
  assert.deepEqual(rules(validateBody(emptyRelated, POLICY)), ["body:section-empty"]);

  const missingKeyword = FULL_SECTIONS;
  assert.deepEqual(rules(validateBody(missingKeyword, POLICY)), ["body:closing-keyword-missing"]);
});

test("body validation accepts line-start non-closing markers and rejects inline or negated closers", () => {
  for (const marker of [
    "Refs: #173",
    "Relates to: melodic-software/control-hub#89",
    "- Refs: #173",
    "* Relates to: #173",
    "+ Refs: #173",
    "  Refs: #173  ",
  ]) {
    assert.deepEqual(rules(validateBody(`${marker}\n\n${FULL_SECTIONS}`, POLICY)), [], marker);
  }

  for (const invalid of [
    "See Refs: #173 for context",
    "Refs: #173 and more",
    "> Refs: #173",
    "-Refs: #173",
    "This does not close #173",
  ]) {
    assert.deepEqual(
      rules(validateBody(`${invalid}\n\n${FULL_SECTIONS}`, POLICY)),
      ["body:closing-keyword-missing"],
      invalid,
    );
  }
});

test("body validation accepts every GitHub closing keyword and no near miss", () => {
  const accepted = ["close", "fix", "resolve"]
    .flatMap((verb) => ["", "e", "s", "d", "es", "ed"].map((ending) => verb + ending))
    .filter((word) => validateBody(`${word} #173\n\n${FULL_SECTIONS}`, POLICY).length === 0);
  assert.deepEqual(accepted, GITHUB_CLOSING_KEYWORDS);
});

test("a closing keyword counts only on the same line as its reference", () => {
  assert.deepEqual(rules(validateBody(`Closes\n#173\n\n${FULL_SECTIONS}`, POLICY)), [
    "body:closing-keyword-missing",
  ]);
});

test("body validation ignores instructional text inside rendered HTML comments", () => {
  const body = `<!-- Template: Closes #123 -->

No linked issue

${FULL_SECTIONS.replace("- standards#171", "- standards#173")}`;
  assert.deepEqual(rules(validateBody(body, POLICY)), []);
});

test("a code span closes only on an equal backtick run in the same paragraph", () => {
  assert.equal(stripRenderedHtmlComments("a ``b ` c\nd`` e"), "a \n e");
  assert.equal(stripRenderedHtmlComments("a `b `` c\nd"), "a `b `` c\nd");
  assert.equal(stripRenderedHtmlComments("a `b\n\nc` d"), "a `b\n\nc` d");
});

test("a deeper heading stays inside a section and a peer or parent heading ends it", () => {
  const withRelated = (related) => closing(FULL_SECTIONS.replace("- standards#171", related));
  assert.deepEqual(rules(validateBody(withRelated("### Detail"), POLICY)), []);
  assert.deepEqual(rules(validateBody(withRelated("## Extra\ntext"), POLICY)), [
    "body:section-empty",
  ]);
  assert.deepEqual(rules(validateBody(withRelated("# Extra\ntext"), POLICY)), [
    "body:section-empty",
  ]);
});

test("validatePullRequest aggregates title and body findings", () => {
  const findings = validatePullRequest(
    {
      title: "feat: land policy",
      body: closing(
        FULL_SECTIONS.replace("- standards#171", "- ci-workflows thin-runner follow-on"),
      ),
    },
    POLICY,
  );
  assert.deepEqual(findings, []);
});

test("duplicate JSON object members fail closed", () => {
  assert.throws(
    () => parseUniqueJson('{"schemaVersion":1,"schemaVersion":1}', "policy at /tmp/policy.json"),
    (error) =>
      error instanceof ConfigurationError &&
      error.message.includes("policy at /tmp/policy.json") &&
      error.message.includes("duplicate"),
  );
});

function docsOnlyPolicy(closingKeywords) {
  return validatePolicy({
    schemaVersion: 2,
    title: { allowedTypes: ["docs"], requireScope: false },
    body: {
      requiredSections: ["Related"],
      closingKeywords,
      noIssueMarkers: ["No linked issue"],
      nonClosingMarkers: POLICY.body.nonClosingMarkers,
      negatedClosers: POLICY.body.negatedClosers,
    },
  });
}

test("closing keyword validation follows policy-authored keywords", () => {
  const customPolicy = docsOnlyPolicy(["Completes"]);
  const accepted = `Completes #42

## Related
- standards#171`;
  assert.deepEqual(rules(validateBody(accepted, customPolicy)), []);

  const rejected = `Closes #42

## Related
- standards#171`;
  assert.deepEqual(rules(validateBody(rejected, customPolicy)), ["body:closing-keyword-missing"]);
});

test("title validation follows policy-authored allowed types", () => {
  const customPolicy = docsOnlyPolicy(["Closes"]);
  assert.deepEqual(rules(validateTitle("docs: update readme", customPolicy)), []);
  assert.deepEqual(rules(validateTitle("feat: add feature", customPolicy)), [
    "title:title-not-conventional",
  ]);
});

test("canonical policy declares briefing posture, optional conditional sections, and lifecycle rules", () => {
  assert.equal(POLICY.body.briefingMaxLines, 40);
  assert.deepEqual(POLICY.body.optionalSections, [
    "Related",
    "Loosened checks",
    "Follow-ups",
    "Not verified",
  ]);
  assert.equal(POLICY.lifecycle.holdAtCreation.preferDraft, true);
  assert.deepEqual(POLICY.lifecycle.holdAtCreation.fallbackHoldLabels, [
    "needs-human",
    "do-not-merge",
  ]);
  assert.equal(POLICY.lifecycle.mergeQueuePushGuard.field, "isInMergeQueue");
  assert.match(
    POLICY.lifecycle.mergeQueuePushGuard.guidance,
    /To stop a queued pull request, remove it from the merge queue; turning it into a draft does not stop it/,
  );
  assert.throws(
    () => validatePolicy({ ...POLICY, body: { ...POLICY.body, briefingMaxLines: 0 } }),
    /briefingMaxLines must be >= 1/,
  );
  assert.throws(
    () =>
      validatePolicy({
        ...POLICY,
        lifecycle: { ...POLICY.lifecycle, holdAtCreation: { preferDraft: true } },
      }),
    /holdAtCreation must have required property/,
  );
});

test("optional sections may be omitted or filled, and fail when present but empty", () => {
  const withOptional = closing(`${FULL_SECTIONS}

## Loosened checks
Widened allowlist for fixture testing; re-tighten after migration.

## Follow-ups
- (advisory) Track follow-up in #174

## Not verified
Windows runner skipped locally; verified in CI.`);
  assert.deepEqual(rules(validateBody(withOptional, POLICY)), []);

  const emptyOptional = closing(`${FULL_SECTIONS}

## Loosened checks
<!-- untouched comment -->`);
  assert.deepEqual(rules(validateBody(emptyOptional, POLICY)), ["body:section-empty"]);
});

test("CLI runs with zero node_modules dependencies on the default bundled policy.json", async () => {
  const isolated = await mkdtemp(path.join(os.tmpdir(), "pr-convention-zerodep-"));
  try {
    const cliCopy = path.join(isolated, "pr-convention-policy.mjs");
    await copyFile(path.join(MODULE_DIRECTORY, "pr-convention-policy.mjs"), cliCopy);
    await copyFile(path.join(MODULE_DIRECTORY, "policy.json"), path.join(isolated, "policy.json"));

    const passRun = spawnSync(
      process.execPath,
      [
        cliCopy,
        "--title",
        "feat(policy): verify zero-dep fast-path",
        "--body",
        `No linked issue\n\n${FULL_SECTIONS}`,
        "--json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.equal(JSON.parse(passRun.stdout).ok, true);

    const failRun = spawnSync(
      process.execPath,
      [cliCopy, "--title", "bad title", "--body", "empty", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(failRun.status, 1, failRun.stderr);
    assert.equal(JSON.parse(failRun.stdout).ok, false);

    const customBadPath = path.join(isolated, "bad-policy.json");
    await writeFile(customBadPath, JSON.stringify({ schemaVersion: 2, title: {} }));
    const customRun = spawnSync(
      process.execPath,
      [
        path.join(MODULE_DIRECTORY, "pr-convention-policy.mjs"),
        "--policy",
        customBadPath,
        "--title",
        "feat: test",
        "--body",
        `No linked issue\n\n${FULL_SECTIONS}`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(customRun.status, 2);
    assert.match(customRun.stderr, /pr-convention-policy:/u);
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
});
