import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { runLinter } from "./spawn-tool.mjs";

const SNAPSHOT_CONFIG = ".biome-hook.json";

// Why: a formatter that the configuration switches on for one language stays on without the option of that language.
const LANGUAGES = ["css", "graphql", "html", "javascript", "json"];
export const CHECK_WITHOUT_FORMATTER = [
  "check",
  "--formatter-enabled=false",
  ...LANGUAGES.map((language) => `--${language}-formatter-enabled=false`),
];

// Why: on Windows the npm launcher first starts a shell, its helpers and Node, which takes longer than Biome itself.
function findNativeBiome(launcher) {
  if (process.env.BIOME_BINARY) return launcher;
  const packages = path.resolve(path.dirname(launcher), "../@biomejs");
  const natives = fs
    .globSync("cli-*/biome{,.exe}", { cwd: packages })
    .map((name) => path.join(packages, name));
  return natives.length === 1 ? natives[0] : launcher;
}

export function resolveBiome(rootDir, command) {
  return /[/\\]/u.test(command) ? findNativeBiome(path.resolve(rootDir, command)) : command;
}

function toFinding({ category, severity, location, message }) {
  return {
    file: (location?.path ?? "").replaceAll("\\", "/"),
    rule: category,
    severity,
    line: location?.start?.line ?? 1,
    column: location?.start?.column ?? 1,
    message,
  };
}

function parseFindings({ status, stdout, stderr }) {
  const detail = stderr.trim();
  if (stdout.trim() === "") {
    if (status === 0) return [];
    throw new Error(`biome exited 1 without JSON diagnostics: ${detail || "no stderr"}`);
  }
  try {
    return JSON.parse(stdout).diagnostics.map(toFinding);
  } catch (error) {
    throw new Error(`biome emitted invalid JSON (${error.message}): ${detail}`, { cause: error });
  }
}

export function lintFiles({ rootDir, configPath, files, biomeCmd = "biome" }) {
  if (files.length === 0) return [];
  const run = runLinter({
    name: "biome",
    command: biomeCmd,
    args: [
      ...CHECK_WITHOUT_FORMATTER,
      "--reporter=json",
      "--max-diagnostics=none",
      "--no-errors-on-unmatched",
      `--config-path=${configPath}`,
      ...files,
    ],
    cwd: rootDir,
  });
  return parseFindings(run);
}

export function lintSnapshot({ parentDir, config, copies, settings = [], biomeCmd }) {
  if (copies.length === 0) return [];
  const rootDir = fs.mkdtempSync(path.join(parentDir, "biome-snapshot-"));
  try {
    for (const { snapshotPath, content } of [...settings, ...copies]) {
      const copy = path.join(rootDir, snapshotPath);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.writeFileSync(copy, content);
    }
    fs.writeFileSync(path.join(rootDir, SNAPSHOT_CONFIG), JSON.stringify(config));
    const fileByPath = new Map(copies.map(({ snapshotPath, file }) => [snapshotPath, file]));
    return lintFiles({
      rootDir,
      configPath: SNAPSHOT_CONFIG,
      files: [...fileByPath.keys()],
      biomeCmd,
    }).map((finding) => ({ ...finding, file: fileByPath.get(finding.file) ?? finding.file }));
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}
