import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import {
  diffForms,
  loadContract,
  renderAll,
  renderForm,
  validateContract,
} from "./issue-forms.mjs";

const contract = await loadContract();
const clone = () => structuredClone(contract);
const byText = (a, b) => a.localeCompare(b);

test("the committed contract is valid", () => {
  assert.deepEqual(validateContract(contract), []);
});

test("the committed forms match the contract", async () => {
  assert.deepEqual(await diffForms(contract), []);
});

test("each generated form opens with a do-not-edit header that names its source", () => {
  for (const text of Object.values(renderAll(contract))) {
    assert.match(
      text,
      /^# DO NOT EDIT: generated from \S+ components\/issue-body-contract\/contract\.json\.\n/u,
    );
  }
});

test("each generated form carries the contract's name, type, labels and fields", () => {
  for (const type of Object.values(contract.types).filter((t) => t.form !== null)) {
    const form = parse(renderForm(type));
    assert.equal(form.name, type.name);
    assert.equal(form.description, type.description);
    assert.equal(form.type, type.nativeType ?? undefined);
    assert.deepEqual(form.labels ?? [], type.labels);
    assert.deepEqual(
      form.body.map((element) => [
        element.id,
        element.type,
        element.attributes.label,
        typeof element.validations?.required === "boolean" && element.validations.required,
      ]),
      type.fields.map((field) => [field.id, field.kind, field.heading, field.required]),
    );
  }
});

test("a type that applies a status label is rejected: Work status holds the status", () => {
  for (const key of ["task", "decomposed-item"]) {
    for (const label of ["needs-triage", "agent-ready", "needs-human"]) {
      const bad = clone();
      bad.types[key].labels = ["bug", label];
      assert.match(
        validateContract(bad).join("\n"),
        new RegExp(`types\\.${key}\\.labels must not apply status label ${label}`),
      );
    }
  }
});

test("a contract where every form sets a native type is rejected", () => {
  const bad = clone();
  for (const type of Object.values(bad.types)) type.nativeType ??= "Task";
  assert.match(validateContract(bad).join("\n"), /community profile/);
});

test("a type whose labels are not an array is rejected", () => {
  for (const key of ["task", "decomposed-item"]) {
    const bad = clone();
    bad.types[key].labels = "needs-triage";
    assert.match(
      validateContract(bad).join("\n"),
      new RegExp(`types\\.${key}\\.labels must be an array`),
    );
  }
});

test("a type with no form generates no form file", () => {
  assert.equal(contract.types["decomposed-item"].form, null);
  const forms = Object.keys(renderAll(contract));
  assert.deepEqual(
    forms.sort(byText),
    Object.values(contract.types)
      .flatMap((type) => (type.form === null ? [] : [type.form]))
      .sort(byText),
  );
});

test("a repeated heading, a bad kind and a dropdown without options are rejected", () => {
  const bad = clone();
  const fields = bad.types.bug.fields;
  fields[1].heading = fields[0].heading;
  fields[2].kind = "checkbox";
  delete fields[3].options;
  const errors = validateContract(bad).join("\n");
  assert.match(errors, /heading Steps to reproduce repeats/);
  assert.match(errors, /kind must be one of/);
  assert.match(errors, /options is required for a dropdown/);
});

test("an invalid field, type or form name is rejected with its place", () => {
  const bad = clone();
  bad.schemaVersion = 2;
  Object.assign(bad.types.bug, { name: "", nativeType: 1 });
  Object.assign(bad.types.bug.fields[0], { id: "Not Kebab", required: "yes", heading: "" });
  bad.types.bug.fields[2].id = bad.types.bug.fields[1].id;
  bad.types.task.form = bad.types.bug.form;
  bad.types["decomposed-item"].form = "Form.yaml";
  for (const field of bad.types.task.fields) field.required = false;
  const errors = validateContract(bad);
  for (const error of [
    "schemaVersion must be 1, got 2",
    "types.bug.name is required",
    "types.bug.nativeType must be a string or null",
    "types.bug.fields[0].id must be kebab-case",
    "types.bug.fields[0].heading is required",
    "types.bug.fields[0].required must be a boolean",
    `types.bug.fields[2].id ${bad.types.bug.fields[1].id} repeats`,
    `types.task.form ${bad.types.bug.form} is used twice`,
    "types.task needs at least one required field",
    "types.decomposed-item.form must be a kebab-case .yml name or null",
  ]) {
    assert.ok(errors.includes(error), `${error}\n${errors.join("\n")}`);
  }
});

test("a contract without a form is rejected", () => {
  const bad = clone();
  for (const type of Object.values(bad.types)) type.form = null;
  assert.ok(validateContract(bad).includes("types must declare at least one form"));
});

test("drift reports an edited, a missing and an extra form", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "issue-forms-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const forms = renderAll(contract);
  const [first, second, ...rest] = Object.keys(forms);
  await writeFile(path.join(dir, first), `${forms[first]}# hand edit\n`);
  for (const name of rest) await writeFile(path.join(dir, name), forms[name]);
  await writeFile(path.join(dir, "extra.yml"), "name: Extra\n");
  assert.deepEqual(
    (await diffForms(contract, dir)).sort(byText),
    [
      `forms/${first}: differs from what contract.json generates`,
      `forms/${second}: missing`,
      "forms/extra.yml: no contract type generates this form",
    ].sort(byText),
  );
});
