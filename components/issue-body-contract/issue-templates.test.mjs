import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import {
  diffTemplates,
  loadContract,
  renderAll,
  renderTemplate,
  validateContract,
} from "./issue-templates.mjs";

const contract = await loadContract();
const clone = () => structuredClone(contract);
const byText = (a, b) => a.localeCompare(b);

test("the committed contract is valid", () => {
  assert.deepEqual(validateContract(contract), []);
});

test("the committed templates match the contract", async () => {
  assert.deepEqual(await diffTemplates(contract), []);
});

test("the sync delivers the template of every type", async () => {
  const manifest = parse(
    await readFile(path.join(import.meta.dirname, "../../distribution/sync-manifest.yml"), "utf8"),
  );
  assert.deepEqual(
    Object.values(manifest.components["issue-templates"].files).sort(byText),
    Object.keys(renderAll(contract))
      .map((name) => `.github/ISSUE_TEMPLATE/${name}`)
      .sort(byText),
  );
});

test("front matter opens with the do-not-edit line and stays valid YAML", () => {
  const changed = clone();
  changed.types.task.about = "Chores: and # more";
  const text = renderTemplate(changed, changed.types.task);
  assert.ok(
    text.startsWith(
      "---\n# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json.\nname: ",
    ),
  );
  assert.equal(parse(text.split("---\n")[1]).about, "Chores: and # more");
});

test("a changed section description changes every template that uses the section", () => {
  const changed = clone();
  changed.sections["expected-behavior"].description = "Changed for one type.";
  changed.sections.context.description = "Changed for all types.";
  for (const type of Object.values(changed.types)) {
    const text = renderTemplate(changed, type);
    assert.ok(text.includes("Changed for all types."), type.name);
    assert.equal(
      text.includes("Changed for one type."),
      type.sections.includes("expected-behavior"),
      type.name,
    );
  }
});

test("a section description takes the heading of a comment that it names", () => {
  const changed = clone();
  changed.comments.actionRequired.heading = "Needs a person";
  changed.sections.goal.description = "See {actionRequired}, then {actionRequired}.";
  assert.deepEqual(validateContract(changed), []);
  const text = renderTemplate(changed, changed.types.task);
  assert.ok(text.includes("<!-- See Needs a person, then Needs a person. -->"), text);
  assert.ok(text.includes('the pinned comment "Needs a person". -->'), text);
});

test("a template shows its comment, each missing state in quotes, and a folded section without a heading", () => {
  const sections = {
    a: { heading: "A", requiredFrom: "ready", description: "First.", missing: "Undecided" },
    b: {
      heading: "B",
      requiredFrom: "filing",
      lines: [
        { id: "one", label: "One", description: "Number.", missing: "Unknown" },
        { id: "two", label: "Two" },
      ],
    },
    c: {
      heading: "C",
      requiredFrom: "never",
      description: "Both.",
      lines: [{ id: "three", label: "Three" }],
    },
    d: { heading: "D", requiredFrom: "never", description: "Last.", folded: true },
  };
  const text = renderTemplate(
    {
      headingLevels: [2, 3],
      templateComment: "Read\nthis.",
      sections,
      comments: contract.comments,
    },
    { name: "N", about: "About.", nativeType: "Task", sections: ["a", "b", "c", "d"] },
  );
  assert.ok(
    text.endsWith(
      "---\n\n<!--\nRead\nthis.\n-->\n\n" +
        '## A\n\n<!-- First. "Undecided" -->\n\n' +
        '## B\n\n**One:** <!-- Number. "Unknown" -->\n**Two:**\n\n' +
        "## C\n\n<!-- Both. -->\n\n**Three:**\n\n" +
        "<details>\n<summary>D</summary>\n\n<!-- Last. -->\n\n</details>\n",
    ),
    text,
  );
});

test("an invalid section or type is rejected with its place", () => {
  const bad = clone();
  bad.schemaVersion = 1;
  bad.templateComment = "x -->";
  Object.assign(bad.sections.goal, { heading: "", requiredFrom: "later", description: "x -->" });
  delete bad.sections.summary.description;
  bad.sections.environment.lines = [];
  bad.sections.reproduction.lines = [
    { id: "steps", label: "Steps", missing: "Later" },
    { id: "steps", label: "Steps", description: "x -->" },
    { id: "no-label", description: "No label." },
    "Trigger",
    { label: "No id" },
    { id: "Root cause", label: "Root cause", missing: "Met" },
  ];
  Object.assign(bad.types.bug, { nativeType: null, template: "Bug.yml" });
  bad.types.task.sections = ["goal", "goal", "missing"];
  bad.types.feature.sections = [];
  bad.sections.context.heading = "decision log";
  const errors = validateContract(bad);
  for (const error of [
    "schemaVersion must be 2, got 1",
    "templateComment must not close an HTML comment",
    "sections.goal.heading is required",
    "sections.goal.description must not close an HTML comment",
    "sections.goal.requiredFrom must be one of filing, ready, never",
    "sections.summary needs a description or lines",
    "sections.environment.lines must be a non-empty array",
    "sections.reproduction.lines[0].missing must be one of Unknown, Undecided, Unverified",
    "sections.reproduction.lines[1].description must not close an HTML comment",
    "sections.reproduction.lines repeats the id steps",
    "sections.reproduction.lines repeats a label",
    "sections.reproduction.lines[2].label is required",
    "sections.reproduction.lines[3] must be an object",
    "sections.reproduction.lines[4].id must be lower-case words joined by hyphens",
    "sections.reproduction.lines[5].id must be lower-case words joined by hyphens",
    "sections.reproduction.lines[5].missing must be one of Unknown, Undecided, Unverified",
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

test("a missing or invalid comment, and a description that names no comment, are rejected", () => {
  const changed = clone();
  Object.assign(changed.comments.actionRequired, {
    heading: " ",
    description: undefined,
    lines: [{ id: "Step", label: "Step" }],
  });
  changed.sections.goal.description = "See {actionNeeded} and {actionRequired}.";
  assert.deepEqual(validateContract(changed), [
    "comments.actionRequired.heading is required",
    "comments.actionRequired.description is required",
    "comments.actionRequired.lines[0].id must be lower-case words joined by hyphens",
    "comments.actionRequired.lines has no line decision",
    "comments.actionRequired.lines has no line manual-step",
    "sections.goal.description names {actionNeeded}, which is not a comment",
  ]);
  for (const comments of [undefined, {}]) {
    assert.ok(
      validateContract({ ...clone(), comments }).includes(
        "comments.actionRequired must be an object",
      ),
    );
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
  const templates = renderAll(contract);
  const [first, second, ...rest] = Object.keys(templates);
  await writeFile(path.join(dir, first), `${templates[first]}hand edit\n`);
  for (const name of rest) await writeFile(path.join(dir, name), templates[name]);
  await writeFile(path.join(dir, "extra.md"), "extra\n");
  assert.deepEqual(
    (await diffTemplates(contract, dir)).sort(byText),
    [
      `templates/${first}: differs from what contract.json generates`,
      `templates/${second}: missing`,
      "templates/extra.md: no contract type generates this template",
    ].sort(byText),
  );
});
