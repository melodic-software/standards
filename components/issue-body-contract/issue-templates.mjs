#!/usr/bin/env node

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { stringify } from "yaml";

import { evidenceGuidance } from "../pr-convention-policy/evidence.mjs";
import { CONTRACT_PATH, formatContractSection, validateContract } from "./issue-body.mts";

const HERE = import.meta.dirname;

export { CONTRACT_PATH, validateContract };
export const TEMPLATES_DIR = path.join(HERE, "templates");
const POLICY_PATH = path.join(HERE, "..", "pr-convention-policy", "policy.json");
export const REQUIREMENTS = {
  filing: "Required when filing.",
  ready: "Required before work starts.",
  never: "Optional: delete this section if not used.",
};
const HEADER =
  "# DO NOT EDIT: generated from melodic-software/standards components/issue-body-contract/contract.json and components/pr-convention-policy/policy.json.";

function renderSection(section, level, evidence) {
  const guidance = [REQUIREMENTS[section.requiredFrom], section.description, evidence];
  return formatContractSection(section, level, `<!-- ${guidance.filter(Boolean).join(" ")} -->`);
}

export function renderTemplate(contract, type, evidence) {
  const matter = stringify(
    { name: type.name, about: type.about, title: "", type: type.nativeType },
    { lineWidth: 0 },
  );
  const evidenceFor = (key) =>
    key === evidence.places.issue.section ? evidenceGuidance(evidence, "issue") : undefined;
  const body = type.sections
    .map((key) =>
      renderSection(contract.sections[key], contract.headingLevels[0], evidenceFor(key)),
    )
    .join("\n\n");
  return `---\n${HEADER}\n${matter}---\n\n${body}\n`;
}

export function renderAll(contract, evidence) {
  return Object.fromEntries(
    Object.values(contract.types).map((type) => [
      type.template,
      renderTemplate(contract, type, evidence),
    ]),
  );
}

export async function loadContract(file = CONTRACT_PATH) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function loadEvidence() {
  return JSON.parse(await readFile(POLICY_PATH, "utf8")).evidence;
}

export async function diffTemplates(contract, evidence, templatesDir = TEMPLATES_DIR) {
  const expected = renderAll(contract, evidence);
  const present = (await readdir(templatesDir)).filter((name) => name.endsWith(".md"));
  const drift = present
    .filter((name) => !Object.hasOwn(expected, name))
    .map((name) => `templates/${name}: no contract type generates this template`);
  for (const [name, text] of Object.entries(expected)) {
    if (!present.includes(name)) {
      drift.push(`templates/${name}: missing`);
    } else if ((await readFile(path.join(templatesDir, name), "utf8")) !== text) {
      drift.push(`templates/${name}: differs from what the records generate`);
    }
  }
  return drift;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2] ?? "check";
  const contract = await loadContract();
  const evidence = await loadEvidence();
  const say = (stream, line) => stream.write(`${line}\n`);
  const errors = validateContract(contract);
  if (errors.length > 0) {
    for (const error of errors) say(process.stderr, `contract.json: ${error}`);
    process.exit(1);
  }
  if (mode === "write") {
    const templates = renderAll(contract, evidence);
    await mkdir(TEMPLATES_DIR, { recursive: true });
    for (const [name, text] of Object.entries(templates)) {
      await writeFile(path.join(TEMPLATES_DIR, name), text);
    }
    say(process.stdout, `issue-templates: wrote ${Object.keys(templates).length} templates`);
  } else if (mode === "check") {
    const drift = await diffTemplates(contract, evidence);
    if (drift.length > 0) {
      for (const line of drift) say(process.stderr, `drift: ${line}`);
      say(
        process.stderr,
        "Run `node components/issue-body-contract/issue-templates.mjs write` and commit the result.",
      );
      process.exit(1);
    }
    say(process.stdout, "issue-templates: committed templates match contract.json and policy.json");
  } else {
    say(process.stderr, `usage: issue-templates.mjs [check|write], got ${mode}`);
    process.exit(2);
  }
}
