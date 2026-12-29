#!/usr/bin/env node

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { stringify } from "yaml";

const HERE = import.meta.dirname;
export const CONTRACT_PATH = path.join(HERE, "contract.json");
export const FORMS_DIR = path.join(HERE, "forms");
const KINDS = new Set(["textarea", "input", "dropdown"]);
const STATUS_LABELS = ["needs-triage", "agent-ready", "needs-human"];
const HEADER =
  "# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json.\n" +
  "# Edit the contract there and run `node components/issue-body-contract/issue-forms.mjs write`.\n";

function validateFormName(form, forms, at, fail) {
  if (form === null) return;
  if (!/^[a-z0-9-]+\.yml$/.test(form ?? ""))
    fail(`${at}.form must be a kebab-case .yml name or null`);
  if (forms.has(form)) fail(`${at}.form ${form} is used twice`);
  forms.add(form);
}

function validateLabels(labels, at, fail) {
  if (!Array.isArray(labels)) {
    fail(`${at}.labels must be an array`);
    return;
  }
  for (const label of labels.filter((label) => STATUS_LABELS.includes(label)))
    fail(`${at}.labels must not apply status label ${label}: Work status holds it`);
}

const isFilledText = (value) => typeof value === "string" && value !== "";

function validateField(field, where, fail) {
  if (!isFilledText(field.heading)) fail(`${where}.heading is required`);
  if (!KINDS.has(field.kind)) fail(`${where}.kind must be one of ${[...KINDS].join(", ")}`);
  if (typeof field.required !== "boolean") fail(`${where}.required must be a boolean`);
  if ((field.kind === "dropdown") !== Array.isArray(field.options)) {
    fail(`${where}.options is required for a dropdown and only for a dropdown`);
  }
}

function validateFields(fields, at, fail) {
  if (!fields?.some((field) => field.required)) fail(`${at} needs at least one required field`);
  const ids = new Set();
  const headings = new Set();
  for (const [index, field] of (fields ?? []).entries()) {
    const where = `${at}.fields[${index}]`;
    if (!/^[a-z0-9-]+$/.test(field.id ?? "")) fail(`${where}.id must be kebab-case`);
    if (ids.has(field.id)) fail(`${where}.id ${field.id} repeats`);
    if (headings.has(field.heading)) fail(`${where}.heading ${field.heading} repeats`);
    ids.add(field.id);
    headings.add(field.heading);
    validateField(field, where, fail);
  }
}

function validateType(type, forms, at, fail) {
  validateFormName(type.form, forms, at, fail);
  validateLabels(type.labels, at, fail);
  for (const name of ["name", "description"]) {
    if (!isFilledText(type[name])) fail(`${at}.${name} is required`);
  }
  if (type.nativeType !== null && typeof type.nativeType !== "string") {
    fail(`${at}.nativeType must be a string or null`);
  }
  validateFields(type.fields, at, fail);
}

export function validateContract(contract) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (contract.schemaVersion !== 1) fail(`schemaVersion must be 1, got ${contract.schemaVersion}`);
  const forms = new Set();
  const types = contract.types ?? {};
  for (const [key, type] of Object.entries(types)) {
    validateType(type, forms, `types.${key}`, fail);
  }
  if (forms.size === 0) fail("types must declare at least one form");
  const formTypes = Object.values(types).filter((type) => type.form !== null);
  if (formTypes.every((type) => type.nativeType !== null)) {
    fail(
      "at least one type must set nativeType null, or the community profile reports no issue templates",
    );
  }
  return errors;
}

function renderField(field) {
  const attributes = { label: field.heading, description: field.description };
  if (field.placeholder !== undefined) attributes.placeholder = field.placeholder;
  if (field.options !== undefined) attributes.options = field.options;
  const element = { type: field.kind, id: field.id, attributes };
  if (field.required) element.validations = { required: true };
  return element;
}

export function renderForm(type) {
  const form = { name: type.name, description: type.description };
  if (type.nativeType !== null) form.type = type.nativeType;
  if (type.labels.length > 0) form.labels = type.labels;
  form.body = type.fields.map(renderField);
  return HEADER + stringify(form, { lineWidth: 0, flowCollectionPadding: false });
}

export function renderAll(contract) {
  return Object.fromEntries(
    Object.values(contract.types)
      .filter((type) => type.form !== null)
      .map((type) => [type.form, renderForm(type)]),
  );
}

export async function loadContract(file = CONTRACT_PATH) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function diffForms(contract, formsDir = FORMS_DIR) {
  const expected = renderAll(contract);
  const present = (await readdir(formsDir)).filter((name) => name.endsWith(".yml"));
  const drift = [];
  for (const name of present) {
    if (!(name in expected)) drift.push(`forms/${name}: no contract type generates this form`);
  }
  for (const [name, text] of Object.entries(expected)) {
    if (!present.includes(name)) {
      drift.push(`forms/${name}: missing`);
    } else if ((await readFile(path.join(formsDir, name), "utf8")) !== text) {
      drift.push(`forms/${name}: differs from what contract.json generates`);
    }
  }
  return drift;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2] ?? "check";
  const contract = await loadContract();
  const say = (stream, line) => stream.write(`${line}\n`);
  const errors = validateContract(contract);
  if (errors.length > 0) {
    for (const error of errors) say(process.stderr, `contract.json: ${error}`);
    process.exit(1);
  }
  if (mode === "write") {
    const forms = renderAll(contract);
    for (const [name, text] of Object.entries(forms)) {
      await writeFile(path.join(FORMS_DIR, name), text);
    }
    say(process.stdout, `issue-forms: wrote ${Object.keys(forms).length} forms`);
  } else if (mode === "check") {
    const drift = await diffForms(contract);
    if (drift.length > 0) {
      for (const line of drift) say(process.stderr, `drift: ${line}`);
      say(
        process.stderr,
        "Run `node components/issue-body-contract/issue-forms.mjs write` and commit the result.",
      );
      process.exit(1);
    }
    say(process.stdout, "issue-forms: committed forms match contract.json");
  } else {
    say(process.stderr, `usage: issue-forms.mjs [check|write], got ${mode}`);
    process.exit(2);
  }
}
