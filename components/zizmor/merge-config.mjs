#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ALLOWED_OVERLAY_RULES = new Set(["dangerous-triggers", "github-app"]);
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

function parseOverlayAllowedRules(overlayText, { strictRules = true } = {}) {
  const ignoresByRule = new Map();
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

    if (ALLOWED_OVERLAY_RULES.has(currentRule)) {
      if (indent === 4 && trimmed.includes(":")) {
        const key = unquote(trimmed.slice(0, trimmed.indexOf(":")));
        if (FORBIDDEN_OVERLAY_KEYS.has(key) || key !== "ignore") {
          throw new Error(
            `zizmor overlay rule "${currentRule}" may only set "ignore" (found: "${key}").`,
          );
        }
        const inlineRest = trimmed.slice(trimmed.indexOf(":") + 1).trim();
        if (inlineRest.length > 0) {
          throw new Error(`zizmor overlay "${currentRule}.ignore" must use a block sequence.`);
        }
        inIgnoreList = true;
        continue;
      }

      if (inIgnoreList && indent >= 4 && trimmed.startsWith("- ")) {
        const entry = unquote(trimmed.slice(2));
        if (entry.length === 0) {
          throw new Error(`overlay.rules.${currentRule}.ignore entries must be non-empty.`);
        }
        if (entry.includes("*") || entry.includes("..")) {
          throw new Error(
            `overlay.rules.${currentRule}.ignore entry "${entry}" must name an explicit workflow file without wildcards or parent traversal.`,
          );
        }
        if (currentRule === "github-app" && !/^[^:\s]+\.ya?ml:\d+$/u.test(entry)) {
          throw new Error(
            `overlay.rules.github-app.ignore entry "${entry}" must be line-pinned (<workflow>.yml:<line>).`,
          );
        }
        const list = ignoresByRule.get(currentRule) ?? [];
        list.push(entry);
        ignoresByRule.set(currentRule, list);
        continue;
      }

      throw new Error(`unsupported syntax under overlay rule "${currentRule}": "${trimmed}".`);
    }
  }

  for (const [rule, entries] of ignoresByRule.entries()) {
    ignoresByRule.set(rule, [...new Set(entries)]);
  }
  return ignoresByRule;
}

export function mergeZizmorConfigs(baseText, overlayText, options = {}) {
  const normalizedBase = baseText.endsWith("\n") ? baseText : `${baseText}\n`;
  if (overlayText === null || overlayText === undefined || overlayText.trim().length === 0) {
    return normalizedBase;
  }

  const ignoresByRule = parseOverlayAllowedRules(overlayText, options);
  if (ignoresByRule.size === 0) {
    return normalizedBase;
  }

  const blocks = [];
  for (const [rule, ignores] of ignoresByRule.entries()) {
    if (ignores.length === 0) continue;
    const rulePattern = new RegExp(`^ {2}${rule}:`, "m");
    if (rulePattern.test(normalizedBase)) {
      throw new Error(`base zizmor config already defines "${rule}".`);
    }
    blocks.push(
      [`  ${rule}:`, "    ignore:", ...ignores.map((entry) => `      - ${entry}`), ""].join("\n"),
    );
  }

  return `${normalizedBase}${blocks.join("")}`;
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
