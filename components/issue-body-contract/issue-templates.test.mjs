import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import {
  diffTemplates,
  loadContract,
  loadEvidence,
  REQUIREMENTS,
  renderAll,
  renderTemplate,
  validateContract,
} from "./issue-templates.mjs";

const contract = await loadContract();
const evidence = await loadEvidence();
const clone = () => structuredClone(contract);
const byText = (a, b) => a.localeCompare(b);

test("the committed contract is valid", () => {
  assert.deepEqual(validateContract(contract), []);
});

test("the committed templates match the contract", async () => {
  assert.deepEqual(await diffTemplates(contract, evidence), []);
});

test("the sync delivers the template of every type", async () => {
  const manifest = parse(
    await readFile(path.join(import.meta.dirname, "../../distribution/sync-manifest.yml"), "utf8"),
  );
  assert.deepEqual(
    Object.values(manifest.components["issue-templates"].files).sort(byText),
    Object.keys(renderAll(contract, evidence))
      .map((name) => `.github/ISSUE_TEMPLATE/${name}`)
      .sort(byText),
  );
});

test("front matter opens with the do-not-edit line and stays valid YAML", () => {
  const changed = clone();
  changed.types.task.about = "Chores: and # more";
  const text = renderTemplate(changed, changed.types.task, evidence);
  assert.ok(
    text.startsWith(
      "---\n# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json and components/pr-convention-policy/policy.json.\nname: ",
    ),
  );
  assert.equal(parse(text.split("---\n")[1]).about, "Chores: and # more");
});

test("a changed section description changes every template that uses the section", () => {
  const changed = clone();
  changed.sections["expected-behavior"].description = "Changed for one type.";
  changed.sections.goal.description = "Changed for all types.";
  for (const type of Object.values(changed.types)) {
    const text = renderTemplate(changed, type, evidence);
    assert.ok(text.includes("Changed for all types."), type.name);
    assert.equal(
      text.includes("Changed for one type."),
      type.sections.includes("expected-behavior"),
      type.name,
    );
  }
});

test("a section says when it is required, where its evidence goes, and folds only when folded", () => {
  const sections = {
    a: { heading: "A", requiredFrom: "filing", description: "First." },
    b: { heading: "B", requiredFrom: "ready", description: "Second." },
    c: { heading: "C", requiredFrom: "never", description: "Third.", folded: true },
  };
  const text = renderTemplate(
    { headingLevels: [2, 3], sections },
    { name: "N", about: "About.", nativeType: "Task", sections: ["a", "b", "c"] },
    {
      guidance: "Store it: {command}.",
      places: { issue: { section: "b", command: "gh issue artifact create" } },
    },
  );
  assert.ok(
    text.endsWith(
      `## A\n\n<!-- ${REQUIREMENTS.filing} First. -->\n\n` +
        `## B\n\n<!-- ${REQUIREMENTS.ready} Second. Store it: gh issue artifact create. -->\n\n` +
        `<details>\n<summary>C</summary>\n\n## C\n\n<!-- ${REQUIREMENTS.never} Third. -->\n\n</details>\n`,
    ),
  );
});

test("an invalid section or type is rejected with its place", () => {
  const bad = clone();
  bad.schemaVersion = 1;
  Object.assign(bad.sections.goal, { heading: "", requiredFrom: "later", description: "x -->" });
  Object.assign(bad.types.bug, { nativeType: null, template: "Bug.yml" });
  bad.types.task.sections = ["goal", "goal", "missing"];
  bad.types.feature.sections = [];
  bad.sections.context.heading = "decisions";
  const errors = validateContract(bad);
  for (const error of [
    "schemaVersion must be 2, got 1",
    "sections.goal.heading is required",
    "sections.goal.description must not close an HTML comment",
    "sections.goal.requiredFrom must be one of filing, ready, never",
    "types.bug.nativeType is required",
    "types.bug.template must be a kebab-case .md name",
    "types.bug.sections repeats a heading",
    "types.task.sections repeats a section",
    "types.task.sections names unknown section missing",
    "types.feature needs at least one section",
  ]) {
    assert.ok(errors.includes(error), `${error}\n${errors.join("\n")}`);
  }
});

test("no types, or two types with one template, are rejected", () => {
  assert.ok(
    validateContract({ ...clone(), types: {} }).includes("types must declare at least one type"),
  );
  const shared = clone();
  shared.types.task.template = shared.types.bug.template;
  assert.ok(validateContract(shared).includes("two types share one template"));
});

test("drift reports an edited, a missing and an extra template", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "issue-templates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const templates = renderAll(contract, evidence);
  const [first, second, ...rest] = Object.keys(templates);
  await writeFile(path.join(dir, first), `${templates[first]}hand edit\n`);
  for (const name of rest) await writeFile(path.join(dir, name), templates[name]);
  await writeFile(path.join(dir, "extra.md"), "extra\n");
  assert.deepEqual(
    (await diffTemplates(contract, evidence, dir)).sort(byText),
    [
      `templates/${first}: differs from what the records generate`,
      `templates/${second}: missing`,
      "templates/extra.md: no contract type generates this template",
    ].sort(byText),
  );
});
