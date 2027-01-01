import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { renderFleetAuditIssueBody } from "../../.github/capabilities/fleet-audit/report-format.ts";
import { renderIssueBody } from "../../.github/capabilities/scheduled-workflows/report-format.ts";
import { validateContract } from "../issue-body-contract/issue-body.mts";
import { renderAll as renderIssueTemplates } from "../issue-body-contract/issue-templates.mjs";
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

const validate = (changed) => validateInputs(changed, contract);

function withBody(overrides) {
  return { ...policy, body: { ...policy.body, ...overrides } };
}

test("the committed records validate", () => {
  assert.deepEqual(validate(policy), []);
});

test("section lines that miss a section or stand in another order are rejected", () => {
  const { Risk: _risk, ...withoutRisk } = policy.body.sectionLines;
  const { Summary, ...others } = policy.body.sectionLines;
  for (const sectionLines of [withoutRisk, { ...others, Summary }]) {
    const errors = validate(withBody({ sectionLines }));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /body\.sectionLines keys .* must equal body\.requiredSections/u);
  }
});

test("a section without an id, and an id of an undeclared or repeated section, are rejected", () => {
  const { risk: _risk, ...withoutRisk } = policy.body.sectionIds;
  for (const sectionIds of [
    withoutRisk,
    { ...policy.body.sectionIds, notes: "Notes" },
    { ...policy.body.sectionIds, overview: "Summary" },
  ]) {
    const errors = validate(withBody({ sectionIds }));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /body\.sectionIds headings .* must equal body\.requiredSections/u);
  }
});

test("a labeled line without an id, a repeated id and a missing that is no state are rejected", () => {
  const Summary = [
    { label: "What" },
    { id: "why", label: "Why" },
    { id: "why", label: "Reason", description: "x", missing: "Later" },
    { description: "y", missing: "Met" },
  ];
  const at = 'policy.json body.sectionLines["Summary"]';
  assert.deepEqual(validate(withBody({ sectionLines: { ...policy.body.sectionLines, Summary } })), [
    `${at} line "What" has no id`,
    `${at} repeats the id why`,
    `${at} missing "Later" must be one of Unknown, Undecided, Unverified`,
    `${at} missing "Met" must be one of Unknown, Undecided, Unverified`,
  ]);
});

test("a repeated id or text of a state is rejected", () => {
  const [first] = policy.states;
  assert.deepEqual(validate({ ...policy, states: [...policy.states, first] }), [
    "policy.json states repeats the id unknown",
    "policy.json states repeats the text Unknown",
  ]);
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

const twoSections = withBody({
  requiredSections: ["Summary"],
  optionalSections: ["Notes"],
  sectionLines: {
    Summary: [
      { id: "what", label: "What", description: "One line." },
      { id: "why", label: "Why" },
      { description: "A picture." },
    ],
    Notes: [{ description: "More.", missing: "Unknown" }],
  },
  closingGuidance: "Closes #N, for each issue.",
});

test("the template shows the lines of each section between its comment and the closing comment", () => {
  assert.equal(
    renderTemplate(twoSections, { templateComment: "Read\nthis." }),
    "<!--\nRead\nthis.\n-->\n\n" +
      "## Summary\n\n**What:** <!-- One line. -->\n**Why:**\n\n<!-- A picture. -->\n\n" +
      '## Notes\n\n<!-- More. "Unknown" -->\n\n' +
      "<!-- Closes #N, for each issue. -->\n",
  );
});

test("the guide separates required from optional sections and names each missing state", () => {
  const text = renderGuide(twoSections, contract, issueFields);
  const [required, optional] = text.split("These sections are optional.");
  assert.ok(required.includes("### Summary\n\n- **What:** One line.\n- **Why:**\n- A picture.\n"));
  assert.ok(optional.includes('### Notes\n\n- More. If it is missing: "Unknown".\n'));
  assert.ok(optional.includes("- Closes #N, for each issue.\n"));
});

test("a section that is both required and optional is rejected", () => {
  const { Summary, Verification } = policy.body.sectionLines;
  const errors = validate(
    withBody({ optionalSections: ["Summary"], sectionLines: { Summary, Verification } }),
  );
  assert.ok(errors.some((error) => /overlaps body\.requiredSections: \[Summary\]/u.test(error)));
});

test("the guide defines a section once and names the types that use it", () => {
  const text = renderGuide(policy, {
    headingLevels: [2],
    sections: {
      shared: { heading: "Shared", requiredFrom: "filing", description: "Both." },
      one: { heading: "One", requiredFrom: "never", folded: true, description: "Single." },
      two: {
        heading: "Two",
        requiredFrom: "ready",
        lines: [{ id: "version", label: "Version", description: "Number.", missing: "Unknown" }],
      },
      "decision-log": { heading: "Decisions", requiredFrom: "never", description: "Each." },
    },
    types: {
      a: { name: "A", about: "First.", template: "a.md", nativeType: "Bug", sections: ["shared"] },
      b: {
        name: "B",
        about: "Second.",
        template: "b.md",
        nativeType: "Task",
        sections: ["shared", "one", "two"],
      },
    },
  });
  assert.equal(text.split("- `Shared` (required when filing; every type): Both.").length, 2);
  assert.match(text, /- `One` \(optional; B; a `<details>` block .*\): Single\./u);
  assert.ok(
    text.includes(
      '- `Two` (required before work starts; B):\n  - **Version:** Number. If it is missing: "Unknown".\n',
    ),
  );
  assert.ok(text.includes("| A | First. | `a.md` | `Bug` |"));
});

function withEvidence(overrides) {
  return { ...policy, evidence: { ...policy.evidence, ...overrides } };
}

test("the guide names the place, the commands and every wrong place of evidence once", () => {
  const guide = renderGuide(policy, contract, issueFields);
  const text = guide.slice(guide.indexOf("\n## Evidence\n"), guide.indexOf("\n## Issues\n"));
  const { places, wrongPlaces } = policy.evidence;
  for (const { place, command, imageCommand } of Object.values(places)) {
    for (const part of [place, command, imageCommand]) {
      assert.equal(text.split(part).length, 2, part);
    }
  }
  for (const { rule } of wrongPlaces) assert.equal(text.split(rule).length, 2, rule);
  assert.equal(guide.split("[Evidence](#evidence)").length, 3);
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

test("a renamed heading, label and state reach every text without a change in code", () => {
  const renames = {
    "Actual behavior": "Observed result",
    "Decision log": "Record of choices",
    "Alternatives considered": "Options we rejected",
    "Root cause": "Proven origin",
    "Blast radius": "Reach of a failure",
    Unknown: "Not available",
    "None known": "Nothing found",
  };
  const rename = (rules) =>
    JSON.parse(
      Object.entries(renames).reduce(
        (text, [from, to]) => text.replaceAll(from, to),
        JSON.stringify(rules),
      ),
    );
  const render = (rules, types) => {
    const { states } = rules;
    const audit = { contract: types, states, runUrl: "https://example.com/run" };
    return {
      ...renderAll(rules, types, issueFields),
      ...renderIssueTemplates(types),
      fleetAudit: renderFleetAuditIssueBody({
        ...audit,
        visibility: "public",
        repository: "acme/widget",
        failedChecks: ["Check action pins"],
      }),
      scheduledAudit: renderIssueBody({ ...audit, visibility: "public", rows: [] }),
    };
  };
  const renamedPolicy = rename(policy);
  const renamedContract = rename(contract);
  assert.deepEqual(validateInputs(renamedPolicy, renamedContract), []);
  assert.deepEqual(validateContract(renamedContract, renamedPolicy.states), []);
  const before = render(policy, contract);
  const after = render(renamedPolicy, renamedContract);
  for (const [name, text] of Object.entries(before)) {
    for (const [from, to] of Object.entries(renames)) {
      assert.ok(!after[name].includes(from), `${name} still says ${from}`);
      assert.equal(after[name].split(to).length, text.split(from).length, `${name}: ${to}`);
    }
  }
  for (const audit of ["fleetAudit", "scheduledAudit"]) {
    assert.ok(after[audit].includes("## Observed result\n"), audit);
    assert.ok(after[audit].includes("**Proven origin:** Not available"), audit);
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
