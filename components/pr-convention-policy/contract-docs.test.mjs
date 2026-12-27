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

const { policy, contract, issueFields } = await loadInputs();

function withBody(overrides) {
  return { ...policy, body: { ...policy.body, ...overrides } };
}

test("the committed records validate", () => {
  assert.deepEqual(validateInputs(policy), []);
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
    withBody({
      optionalSections: ["Summary"],
      optionalSectionGuidance: { Summary: "dup" },
    }),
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

test("rendered guide documents briefing posture, conditional sections, lifecycle holds, and bot-filed issue headings", () => {
  const text = renderGuide(policy, contract, issueFields);
  assert.match(text, /target `<=40` lines/);
  assert.match(text, /- `## Loosened checks`:/);
  assert.match(text, /- `## Follow-ups`:/);
  assert.match(text, /- `## Not verified`:/);
  assert.match(text, /^## Pull request lifecycle$/m);
  assert.match(text, /Hold at creation time:.*`--draft`.*`needs-human`.*`do-not-merge`/);
  assert.match(text, /Check merge queue before pushing:.*`isInMergeQueue`/);
  assert.match(
    text,
    /Repo-parity pre-PR discovery:.*`checks\.prePrCommand`.*`checks\.affectedTestCommand`.*`docs\/conventions\/source-control\.yaml`.*`AGENTS\.md`/,
  );
  assert.match(text, /printf '%s\\n' "\$PWD"/);
  assert.match(text, /Synchronized reviewer barrier:.*Codex/);
  assert.match(text, /Round-1 allowlist-first baseline:/);
  assert.match(text, /Review convergence circuit-breaker:.*`loop\.review-rounds`/);
  assert.match(
    text,
    /Capability-based PR lifecycle:.*`readonly`.*`draft-pr`.*`pr-held`.*`pr-autonomous`.*issue-tracker\.md#closing-pull-requests-and-pr-lifecycle.*autonomy-boundaries\.md/,
  );
  assert.doesNotMatch(text, /Tier 3 intent, architecture/);
  assert.match(text, /never open a 0-heading issue body/);
  assert.match(
    text,
    /For a `Bug Report`, `Steps to reproduce`,\n`Expected behavior`, and `Actual behavior` together serve as the verifiable acceptance criteria\./,
  );
  assert.match(
    text,
    /For the two-stage intake and admission funnel and direct owner fast-path rules, see \[issue-tracker\.md\]\(.*#axis-2-trusted-lane-admission-and-holds-work-status\)\./,
  );
  for (const status of [
    "needs-triage",
    "confirmed",
    "needs-reporter-info",
    "needs-owner-decision",
    "needs-spec",
    "needs-prototype",
    "ready",
    "agent-ready",
    "needs-human",
    "deferred",
  ]) {
    assert.ok(text.includes(`\`${status}\``), `guide missing Work status ${status}`);
  }
  assert.doesNotMatch(text, /—/);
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

test("the guide states that a repository's own template, forms and AGENTS.md win, before its first section", () => {
  const text = renderGuide(policy, contract);
  const precedence = text.indexOf("This guide is the organization default.");
  assert.ok(precedence > 0);
  assert.ok(precedence < text.indexOf("\n## "));
  assert.match(
    text,
    /PR template, issue forms or\n`AGENTS\.md` differ from it, the repository's own wins/,
  );
});

test("the guide names the unset Work status floor and the routing labels", () => {
  const text = renderGuide(policy, contract, issueFields);
  assert.match(text, /`Work status` field unset, which is the triage floor/);
  assert.match(text, /^- `session-owned`: /m);
  assert.match(text, /planning or grilling entry on tracked issues/);
  assert.match(text, /actively driven session or swarm pull requests, and clear it on handoff/);
  assert.doesNotMatch(text, /`attended`/);
  assert.match(text, /^- `needs-human` \(pull requests only\): /m);
  assert.match(text, /^- `needs-session` \(pull requests only\): /m);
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
