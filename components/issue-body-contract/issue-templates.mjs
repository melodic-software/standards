#!/usr/bin/env node

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { stringify } from "yaml";

import {
  CONTRACT_PATH,
  formatContractSection,
  sectionDescription,
  validateContract,
} from "./issue-body.mts";
import { renderLines, renderTemplateComment, sectionLines } from "./template-lines.mjs";

const HERE = import.meta.dirname;

export { CONTRACT_PATH, validateContract };
export const TEMPLATES_DIR = path.join(HERE, "templates");
const HEADER =
  "# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json.";

export function renderTemplate(contract, typeKey) {
  const type = contract.types[typeKey];
  const matter = stringify(
    { name: type.name, about: type.about, title: "", type: type.nativeType },
    { lineWidth: 0 },
  );
  const sections = type.sections.map((key) => {
    const section = contract.sections[key];
    const description = sectionDescription(section, contract, typeKey);
    return formatContractSection(
      section,
      contract.headingLevels[0],
      renderLines(sectionLines({ ...section, description })),
    );
  });
  const body = [renderTemplateComment(contract.templateComment), ...sections].join("\n\n");
  return `---\n${HEADER}\n${matter}---\n\n${body}\n`;
}

export function renderAll(contract) {
  return Object.fromEntries(
    Object.entries(contract.types).map(([key, { template }]) => [
      template,
      renderTemplate(contract, key),
    ]),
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
