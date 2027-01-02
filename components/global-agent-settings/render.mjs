import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { render as antigravity } from "./adapters/antigravity.mjs";
import { render as claudeCode } from "./adapters/claude-code.mjs";
import { render as codex } from "./adapters/codex.mjs";
import { render as grokBuild } from "./adapters/grok-build.mjs";

export const RENDERED = path.join(import.meta.dirname, "rendered");

export function readPreferences() {
  const source = path.join(import.meta.dirname, "preferences.json");
  return JSON.parse(readFileSync(source, "utf8"));
}

export function renderAll(preferences = readPreferences()) {
  return Object.assign(
    {},
    ...[antigravity, claudeCode, codex, grokBuild].map((adapt) => adapt(preferences)),
  );
}

if (import.meta.main) {
  mkdirSync(RENDERED, { recursive: true });
  for (const [name, content] of Object.entries(renderAll())) {
    writeFileSync(path.join(RENDERED, name), content);
  }
}
