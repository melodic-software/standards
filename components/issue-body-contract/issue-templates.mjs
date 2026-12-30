#!/usr/bin/env node

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { stringify } from "yaml";

const HERE = import.meta.dirname;
export const CONTRACT_PATH = path.join(HERE, "contract.json");
export const TEMPLATES_DIR = path.join(HERE, "templates");
export const REQUIREMENTS = {
  filing: "Required when filing.",
  ready: "Required before work starts.",
  never: "Optional: delete this section if not used.",
};
const HEADER =
  "# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json.";

const isFilledText = (value) => typeof value === "string" && value !== "";

function validateSection(section, at, fail) {
  for (const name of ["heading", "description"]) {
    if (!isFilledText(section[name])) fail(`${at}.${name} is required`);
  }
  if (section.description?.includes("-->")) {
    fail(`${at}.description must not close an HTML comment`);
  }
  if (!Object.hasOwn(REQUIREMENTS, section.requiredFrom)) {
    fail(`${at}.requiredFrom must be one of ${Object.keys(REQUIREMENTS).join(", ")}`);
  }
}

function validateType(type, sections, at, fail) {
  for (const name of ["name", "about", "nativeType"]) {
    if (!isFilledText(type[name])) fail(`${at}.${name} is required`);
  }
  if (!/^[a-z0-9-]+\.md$/u.test(type.template ?? "")) {
    fail(`${at}.template must be a kebab-case .md name`);
  }
  const keys = type.sections ?? [];
  if (keys.length === 0) fail(`${at} needs at least one section`);
  if (new Set(keys).size !== keys.length) fail(`${at}.sections repeats a section`);
  const headings = keys.map((key) => sections[key]?.heading?.trim().toLowerCase()).filter(Boolean);
  if (new Set(headings).size !== headings.length) fail(`${at}.sections repeats a heading`);
  for (const key of keys.filter((key) => !Object.hasOwn(sections, key))) {
    fail(`${at}.sections names unknown section ${key}`);
  }
}

export function validateContract(contract) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (contract.schemaVersion !== 2) fail(`schemaVersion must be 2, got ${contract.schemaVersion}`);
  const sections = contract.sections ?? {};
  for (const [key, section] of Object.entries(sections)) {
    validateSection(section, `sections.${key}`, fail);
  }
  const types = Object.entries(contract.types ?? {});
  if (types.length === 0) fail("types must declare at least one type");
  for (const [key, type] of types) validateType(type, sections, `types.${key}`, fail);
  const templates = types.map(([, type]) => type.template);
  if (new Set(templates).size !== templates.length) fail("two types share one template");
  return errors;
}

function renderSection(section, level) {
  const comment = `<!-- ${REQUIREMENTS[section.requiredFrom]} ${section.description} -->`;
  const text = `${"#".repeat(level)} ${section.heading}\n\n${comment}`;
  if (!section.folded) return text;
  return `<details>\n<summary>${section.heading}</summary>\n\n${text}\n\n</details>`;
}

export function renderTemplate(contract, type) {
  const matter = stringify(
    { name: type.name, about: type.about, title: "", type: type.nativeType },
    { lineWidth: 0 },
  );
  const body = type.sections
    .map((key) => renderSection(contract.sections[key], contract.headingLevels[0]))
    .join("\n\n");
  return `---\n${HEADER}\n${matter}---\n\n${body}\n`;
}

export function renderAll(contract) {
  return Object.fromEntries(
    Object.values(contract.types).map((type) => [type.template, renderTemplate(contract, type)]),
  );
}

export async function loadContract(file = CONTRACT_PATH) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function diffTemplates(contract, templatesDir = TEMPLATES_DIR) {
  const expected = renderAll(contract);
  const present = (await readdir(templatesDir)).filter((name) => name.endsWith(".md"));
  const drift = present
    .filter((name) => !Object.hasOwn(expected, name))
    .map((name) => `templates/${name}: no contract type generates this template`);
  for (const [name, text] of Object.entries(expected)) {
    if (!present.includes(name)) {
      drift.push(`templates/${name}: missing`);
    } else if ((await readFile(path.join(templatesDir, name), "utf8")) !== text) {
      drift.push(`templates/${name}: differs from what contract.json generates`);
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
    const templates = renderAll(contract);
    await mkdir(TEMPLATES_DIR, { recursive: true });
    for (const [name, text] of Object.entries(templates)) {
      await writeFile(path.join(TEMPLATES_DIR, name), text);
    }
    say(process.stdout, `issue-templates: wrote ${Object.keys(templates).length} templates`);
  } else if (mode === "check") {
    const drift = await diffTemplates(contract);
    if (drift.length > 0) {
      for (const line of drift) say(process.stderr, `drift: ${line}`);
      say(
        process.stderr,
        "Run `node components/issue-body-contract/issue-templates.mjs write` and commit the result.",
      );
      process.exit(1);
    }
    say(process.stdout, "issue-templates: committed templates match contract.json");
  } else {
    say(process.stderr, `usage: issue-templates.mjs [check|write], got ${mode}`);
    process.exit(2);
  }
}
