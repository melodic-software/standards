#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ALLOWED_OVERLAY_RULES = new Set(["dangerous-triggers"]);
const FORBIDDEN_OVERLAY_KEYS = new Set(["disable", "config"]);

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseOverlayDangerousTriggers(overlayText, { strictRules = true } = {}) {
  const ignores = [];
  let inRules = false;
  let currentRule = null;
  let inIgnoreList = false;

  for (const rawLine of overlayText.split(/\r?\n/)) {
    const line = stripComment(rawLine).trimEnd();
    if (line.trim().length === 0) {
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();

    if (indent === 0) {
      if (trimmed !== "rules:") {
        throw new Error(
          `zizmor overlay may only declare top-level "rules:" (found: "${trimmed}").`,
        );
      }
      inRules = true;
      currentRule = null;
      inIgnoreList = false;
      continue;
    }

    if (!inRules) {
      throw new Error(`unexpected indented line before "rules:": "${trimmed}".`);
    }

    if (indent === 2 && trimmed.endsWith(":")) {
      currentRule = unquote(trimmed.slice(0, -1));
      inIgnoreList = false;
      if (strictRules && !ALLOWED_OVERLAY_RULES.has(currentRule)) {
        throw new Error(
          `zizmor overlay may only extend ${[...ALLOWED_OVERLAY_RULES].join(", ")}; found disallowed rule "${currentRule}".`,
        );
      }
      continue;
    }

    if (currentRule === "dangerous-triggers") {
      if (indent === 4 && trimmed.includes(":")) {
        const key = unquote(trimmed.slice(0, trimmed.indexOf(":")));
        if (FORBIDDEN_OVERLAY_KEYS.has(key) || key !== "ignore") {
          throw new Error(
            `zizmor overlay rule "dangerous-triggers" may only set "ignore" (found: "${key}").`,
          );
        }
        const inlineRest = trimmed.slice(trimmed.indexOf(":") + 1).trim();
        if (inlineRest.length > 0) {
          throw new Error('zizmor overlay "dangerous-triggers.ignore" must use a block sequence.');
        }
        inIgnoreList = true;
        continue;
      }

      if (inIgnoreList && indent >= 4 && trimmed.startsWith("- ")) {
        const entry = unquote(trimmed.slice(2));
        if (entry.length === 0) {
          throw new Error("overlay.rules.dangerous-triggers.ignore entries must be non-empty.");
        }
        if (entry.includes("*") || entry.includes("..")) {
          throw new Error(
            `overlay.rules.dangerous-triggers.ignore entry "${entry}" must name an explicit workflow file without wildcards or parent traversal.`,
          );
        }
        ignores.push(entry);
        continue;
      }

      throw new Error(`unsupported syntax under overlay rule "dangerous-triggers": "${trimmed}".`);
    }
  }

  return [...new Set(ignores)];
}

export function mergeZizmorConfigs(baseText, overlayText, options = {}) {
  const normalizedBase = baseText.endsWith("\n") ? baseText : `${baseText}\n`;
  if (overlayText === null || overlayText === undefined || overlayText.trim().length === 0) {
    return normalizedBase;
  }

  const ignores = parseOverlayDangerousTriggers(overlayText, options);
  if (ignores.length === 0) {
    return normalizedBase;
  }

  if (/^ {2}dangerous-triggers:/m.test(normalizedBase)) {
    throw new Error('base zizmor config already defines "dangerous-triggers".');
  }

  const block = [
    "  dangerous-triggers:",
    "    ignore:",
    ...ignores.map((entry) => `      - ${entry}`),
    "",
  ].join("\n");

  return `${normalizedBase}${block}`;
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: "string" },
      overlay: { type: "string" },
      output: { type: "string" },
      "allow-full-config": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (!values.base || !values.output) {
    throw new Error(
      "usage: merge-config.mjs --base <path> [--overlay <path>] [--allow-full-config] --output <path>",
    );
  }

  const baseText = await readFile(path.resolve(values.base), "utf8");
  const overlayText =
    values.overlay && existsSync(path.resolve(values.overlay))
      ? await readFile(path.resolve(values.overlay), "utf8")
      : null;

  const rendered = mergeZizmorConfigs(baseText, overlayText, {
    strictRules: !values["allow-full-config"],
  });
  await writeFile(path.resolve(values.output), rendered, "utf8");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`merge-config: ${error.message}\n`);
    process.exitCode = 1;
  });
}
