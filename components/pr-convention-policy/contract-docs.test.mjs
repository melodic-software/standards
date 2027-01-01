import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  diffOutputs,
  loadInputs,
  OUTPUTS,
  renderAll,
  renderGuide,
  renderTemplate,
  validateInputs,
} from "./contract-docs.mjs";
import { evidenceGuidance } from "./evidence.mjs";

const { policy, contract, issueFields } = await loadInputs();

const validate = (changed) => validateInputs(changed, contract);

function withBody(overrides) {
  return { ...policy, body: { ...policy.body, ...overrides } };
}

test("the committed records validate", () => {
  assert.deepEqual(validate(policy), []);
});

test("sectionAliases targeting missing or declared sections are rejected", () => {
  const missingKeyErrors = validate(withBody({ sectionAliases: { Missing: ["X"] } }));
  assert.equal(missingKeyErrors.length, 1);
  assert.match(missingKeyErrors[0], /is not in body\.requiredSections/u);

  const overlapErrors = validate(withBody({ sectionAliases: { Fix: ["Related"] } }));
  assert.equal(overlapErrors.length, 1);
  assert.match(overlapErrors[0], /overlaps declared sections/u);
});

test("guidance keys that differ from requiredSections are rejected", () => {
  const errors = validate(
    withBody({
      requiredSections: ["Summary", "Verification"],
      sectionAliases: undefined,
      sectionGuidance: { Summary: "s" },
    }),
  );
  assert.equal(errors.length, 1);
  assert.match(
    errors[0],
    /sectionGuidance keys \[Summary\] must equal .*\[Summary, Verification\]/,
  );
});

test("a title type without a description is rejected", () => {
  const { test: _test, ...typeDescriptions } = policy.title.typeDescriptions;
  const errors = validate({ ...policy, title: { ...policy.title, typeDescriptions } });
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
  const errors = validate(
    withBody({
      requiredSections: ["Summary", "Verification"],
      sectionAliases: undefined,
      sectionGuidance: { Verification: "v", Summary: "s" },
    }),
  );
  assert.equal(errors.length, 1);
});

test("a policy that drops the steered no-issue marker is rejected", () => {
  const errors = validate(withBody({ noIssueMarkers: ["No linked issue"] }));
  assert.deepEqual(errors, [
    'policy.json body.noIssueMarkers no longer accepts "No related issue"',
  ]);
});

test("a policy that drops the steered non-closing marker is rejected", () => {
  const errors = validate(withBody({ nonClosingMarkers: ["Relates to"] }));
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
  const mismatch = validate(
    withBody({
      optionalSections: ["Loosened checks", "Follow-ups"],
      optionalSectionGuidance: { "Loosened checks": "why" },
    }),
  );
  assert.equal(mismatch.length, 1);
  assert.match(mismatch[0], /optionalSectionGuidance keys/);

  const overlap = validate(
    withBody({ optionalSections: ["Summary"], optionalSectionGuidance: { Summary: "dup" } }),
  );
  assert.equal(overlap.length, 1);
  assert.match(overlap[0], /overlaps body\.requiredSections/);
});

test("rendered template keeps conditional sections inside HTML comments so required headings stay exact", () => {
  const text = renderTemplate(policy);
  assert.match(text, /target <=40 lines/);
  assert.ok(text.includes(evidenceGuidance(policy.evidence, "pullRequest")));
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

test("the guide defines a section once and names the types that use it", () => {
  const text = renderGuide(policy, {
    headingLevels: [2],
    sections: {
      shared: { heading: "Shared", requiredFrom: "filing", description: "Both." },
      one: { heading: "One", requiredFrom: "never", folded: true, description: "Single." },
    },
    types: {
      a: { name: "A", about: "First.", template: "a.md", nativeType: "Bug", sections: ["shared"] },
      b: {
        name: "B",
        about: "Second.",
        template: "b.md",
        nativeType: "Task",
        sections: ["shared", "one"],
      },
    },
  });
  assert.equal(text.split("- `Shared` (required when filing; every type): Both.").length, 2);
  assert.ok(text.includes("- `One` (optional; B; folded in a `<details>` block): Single."));
  assert.ok(text.includes("| A | First. | `a.md` | `Bug` |"));
});

function withEvidence(overrides) {
  return { ...policy, evidence: { ...policy.evidence, ...overrides } };
}

test("the guide names the place, the commands and every wrong place of evidence once", () => {
  const text = renderGuide(policy, contract, issueFields);
  const { places, wrongPlaces } = policy.evidence;
  for (const { place, command, imageCommand } of Object.values(places)) {
    for (const part of [place, command, imageCommand]) {
      assert.equal(text.split(part).length, 2, part);
    }
  }
  for (const { rule } of wrongPlaces) assert.equal(text.split(rule).length, 2, rule);
  assert.equal(text.split("[Evidence](#evidence)").length, 3);
});

test("an evidence section, placeholder or pattern that does not exist is rejected", () => {
  const { places } = policy.evidence;
  assert.deepEqual(
    validate(
      withEvidence({
        guidance: "{place}: {nothing}",
        places: {
          pullRequest: { ...places.pullRequest, section: "Proof" },
          issue: { ...places.issue, section: "proof" },
        },
        wrongPlaces: [{ rule: "Broken.", patterns: ["("] }],
      }),
    ),
    [
      'policy.json evidence.places.pullRequest.section "Proof" is not in body.requiredSections',
      'policy.json evidence.places.issue.section "proof" is not a section of contract.json',
      "policy.json evidence.guidance names {nothing}, which places.pullRequest lacks",
      "policy.json evidence.guidance names {nothing}, which places.issue lacks",
      "policy.json evidence.wrongPlaces: Invalid regular expression: /(/u: Unterminated group",
    ],
  );
});

const isMisplaced = (line) =>
  policy.evidence.wrongPlaces
    .flatMap(({ patterns }) => patterns ?? [])
    .some((pattern) =>
      new RegExp(pattern.replaceAll("{repository}", "acme/widget"), "u").test(line),
    );

test("the patterns find evidence in a release or on one computer", () => {
  for (const line of [
    "[film](https://github.com/acme/widget/releases/tag/untagged-0a1b2c3d)",
    "https://github.com/other/place/releases/download/untagged-0a1b2c3d/film.webm",
    "![before](https://github.com/acme/widget/releases/download/evidence-7/before.png)",
    "Images: `/home/alice/shots/before.png`",
    "![before](/Users/alice/shots/before.png)",
    "file:///home/alice/report.html",
    "C:\\Users\\alice\\shots\\before.png",
    "/mnt/c/Users/alice/shots/before.png",
    "The images are in /tmp/shots.",
    "see (/var/tmp/shots/before.png)",
  ]) {
    assert.ok(isMisplaced(line), line);
  }
});

test("the patterns leave releases of other repositories and plain mentions alone", () => {
  for (const line of [
    "[v4.2.0](https://github.com/other/place/releases/tag/v4.2.0)",
    "https://github.com/other/place/releases/download/v4.2.0/tool.tar.gz",
    "https://github.com/acme/widget/releases/tag/v1.0.0",
    "links such as `/releases/tag/untagged-…`",
    "paths such as `/home/…`, `/Users/…` and `/tmp/…`",
    "components/lint/home/alice/config.json",
    "https://example.com/tmp/page and `$RUNNER/tmp/log`",
    "`GET /users/alice/repos`",
  ]) {
    assert.ok(!isMisplaced(line), line);
  }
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
