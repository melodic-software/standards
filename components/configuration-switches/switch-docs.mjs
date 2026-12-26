#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_SWITCHES_PATH,
  loadSwitchesManifest,
  validateSwitchesManifest,
} from "./switches.mjs";

const MODULE_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(MODULE_DIR, "../..");
export const SWITCH_DOCS_REL_PATH = "standards/engineering/configuration-switch-naming.md";
export const DEFAULT_SWITCH_DOCS_PATH = path.join(REPO_ROOT, SWITCH_DOCS_REL_PATH);
export const TABLE_START_MARKER = "<!-- configuration-switches-table:start -->";
export const TABLE_END_MARKER = "<!-- configuration-switches-table:end -->";
const GENERATED_NOTICE =
  "<!-- Generated from components/configuration-switches/switches.json by components/configuration-switches/switch-docs.mjs. Run `node components/configuration-switches/switch-docs.mjs write` after editing switches.json. -->";

const SCOPE_LABELS = Object.freeze({
  organization: "Organization",
  repository: "Repository",
});

const KIND_LABELS = Object.freeze({
  "safety-brake": "Safety brake",
  "cost-gate": "Cost gate",
  "capability-opt-in": "Capability opt-in",
  "stage-opt-out": "Stage opt-out",
  "circuit-breaker": "Provider circuit breaker",
});

const UNSET_STATE_LABELS = Object.freeze({
  disabled: "Off (`disabled`)",
  enabled: "On (`enabled`)",
});

const TABLE_HEADER = "| Switch | Scope | Kind | Unset default | Description |";
const TABLE_SEPARATOR = "| --- | --- | --- | --- | --- |";

function escapeTableCell(value) {
  return String(value).replace(/\r?\n/gu, " ").replaceAll("|", "\\|").trim();
}

function lookupLabel(labels, key, fieldName, switchName) {
  if (!Object.hasOwn(labels, key)) {
    throw new Error(`Switch ${switchName} has unsupported ${fieldName}: ${JSON.stringify(key)}`);
  }
  return labels[key];
}

export function renderSwitchRow(entry) {
  const scope = lookupLabel(SCOPE_LABELS, entry.scope, "scope", entry.name);
  const baseKind = lookupLabel(KIND_LABELS, entry.kind, "kind", entry.name);
  const kind = entry.failClosed ? `${baseKind} (fail-closed)` : baseKind;
  const unsetDefault = lookupLabel(UNSET_STATE_LABELS, entry.unsetState, "unsetState", entry.name);
  const description = escapeTableCell(entry.description);
  return `| \`${entry.name}\` | ${scope} | ${kind} | ${unsetDefault} | ${description} |`;
}

export function renderSwitchesTable(manifest) {
  const validated = validateSwitchesManifest(manifest);
  const rows = validated.switches.map((entry) => renderSwitchRow(entry));
  return [
    TABLE_START_MARKER,
    GENERATED_NOTICE,
    "",
    TABLE_HEADER,
    TABLE_SEPARATOR,
    ...rows,
    "",
    TABLE_END_MARKER,
  ].join("\n");
}

function locateTableMarkers(markdown) {
  const startIndex = markdown.indexOf(TABLE_START_MARKER);
  const endIndex = markdown.indexOf(TABLE_END_MARKER);
  if (startIndex === -1 || endIndex === -1) {
    return {
      ok: false,
      error: `Missing table markers (${TABLE_START_MARKER} ... ${TABLE_END_MARKER})`,
    };
  }
  if (markdown.indexOf(TABLE_START_MARKER, startIndex + TABLE_START_MARKER.length) !== -1) {
    return { ok: false, error: `Duplicate start marker ${TABLE_START_MARKER}` };
  }
  if (markdown.indexOf(TABLE_END_MARKER, endIndex + TABLE_END_MARKER.length) !== -1) {
    return { ok: false, error: `Duplicate end marker ${TABLE_END_MARKER}` };
  }
  if (endIndex < startIndex) {
    return { ok: false, error: "Table end marker appears before start marker" };
  }
  return {
    ok: true,
    startIndex,
    endExclusive: endIndex + TABLE_END_MARKER.length,
  };
}

export function replaceSwitchesTable(markdown, manifest) {
  const located = locateTableMarkers(markdown);
  if (!located.ok) {
    throw new Error(located.error);
  }
  const rendered = renderSwitchesTable(manifest);
  return `${markdown.slice(0, located.startIndex)}${rendered}${markdown.slice(located.endExclusive)}`;
}

function parseTableRowsBySwitch(block) {
  const rows = new Map();
  for (const line of block.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("| `")) {
      continue;
    }
    const match = /^\|\s*`([^`]+)`\s*\|/u.exec(trimmed);
    if (match) {
      rows.set(match[1], trimmed);
    }
  }
  return rows;
}

function collectRowDriftDetails(committedBlock, manifest, docPath) {
  const committedRows = parseTableRowsBySwitch(committedBlock);
  const expectedRows = new Map(
    manifest.switches.map((entry) => [entry.name, renderSwitchRow(entry)]),
  );
  const details = [];

  for (const [name, expectedRow] of expectedRows) {
    const actualRow = committedRows.get(name);
    if (actualRow === undefined) {
      details.push(`${docPath}: missing canonical switch row for \`${name}\``);
    } else if (actualRow !== expectedRow) {
      details.push(
        `${docPath}: row for \`${name}\` differs from switches.json (expected "${expectedRow}", got "${actualRow}")`,
      );
    }
  }
  for (const name of committedRows.keys()) {
    if (!expectedRows.has(name)) {
      details.push(`${docPath}: unexpected switch row \`${name}\` not declared in switches.json`);
    }
  }
  return details;
}

export function checkSwitchDocs({ manifest, markdown, docPath = SWITCH_DOCS_REL_PATH }) {
  const validated = validateSwitchesManifest(manifest);
  const located = locateTableMarkers(markdown);
  if (!located.ok) {
    return [`${docPath}: ${located.error}`];
  }
  const expectedBlock = renderSwitchesTable(validated);
  const committedBlock = markdown.slice(located.startIndex, located.endExclusive);
  if (committedBlock === expectedBlock) {
    return [];
  }
  const details = collectRowDriftDetails(committedBlock, validated, docPath);
  if (details.length > 0) {
    return details;
  }
  return [`${docPath}: canonical switches table block differs from switches.json`];
}

export async function checkSwitchDocsFiles({
  manifestPath = DEFAULT_SWITCHES_PATH,
  docPath = DEFAULT_SWITCH_DOCS_PATH,
  displayPath = SWITCH_DOCS_REL_PATH,
} = {}) {
  const manifest = await loadSwitchesManifest(manifestPath);
  let markdown;
  try {
    markdown = await readFile(docPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return [`${displayPath}: missing`];
    }
    throw error;
  }
  return checkSwitchDocs({ manifest, markdown, docPath: displayPath });
}

export async function writeSwitchDocsFile({
  manifestPath = DEFAULT_SWITCHES_PATH,
  docPath = DEFAULT_SWITCH_DOCS_PATH,
} = {}) {
  const [manifest, markdown] = await Promise.all([
    loadSwitchesManifest(manifestPath),
    readFile(docPath, "utf8"),
  ]);
  const updated = replaceSwitchesTable(markdown, manifest);
  await writeFile(docPath, updated, "utf8");
  return manifest.switches.length;
}

export function parseArguments(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      manifest: { type: "string" },
      doc: { type: "string" },
    },
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one command (check|write), got: ${positionals.join(" ")}`);
  }
  const mode = positionals[0] ?? "check";
  if (mode !== "check" && mode !== "write") {
    throw new Error(`usage: switch-docs.mjs [check|write], got ${mode}`);
  }
  if (values.root !== undefined && values.root.trim() === "") {
    throw new Error("--root must be a non-empty path");
  }
  const root = values.root ? path.resolve(values.root) : REPO_ROOT;
  const manifestPath = values.manifest
    ? path.resolve(values.manifest)
    : path.join(root, "components", "configuration-switches", "switches.json");
  const docPath = values.doc ? path.resolve(values.doc) : path.join(root, SWITCH_DOCS_REL_PATH);
  return { mode, manifestPath, docPath };
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`switch-docs: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }

  if (options.mode === "write") {
    const count = await writeSwitchDocsFile(options);
    process.stdout.write(
      `switch-docs: updated ${SWITCH_DOCS_REL_PATH} with ${count} canonical switch(es).\n`,
    );
    return;
  }

  const drift = await checkSwitchDocsFiles(options);
  if (drift.length > 0) {
    for (const line of drift) {
      process.stderr.write(`drift: ${line}\n`);
    }
    process.stderr.write(
      "Run `node components/configuration-switches/switch-docs.mjs write` and commit the result.\n",
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`switch-docs: ${SWITCH_DOCS_REL_PATH} matches switches.json.\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
