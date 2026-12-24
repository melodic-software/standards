import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const FINDINGS_STATUS = 1;
const SNAPSHOT_CONFIG = ".biome-hook.json";

export function resolveBiome(rootDir, command) {
  return /[/\\]/u.test(command) ? path.resolve(rootDir, command) : command;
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
  const run = spawnSync(
    biomeCmd,
    [
      "lint",
      "--reporter=json",
      "--max-diagnostics=none",
      "--no-errors-on-unmatched",
      `--config-path=${configPath}`,
      ...files,
    ],
    { cwd: rootDir, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY },
  );
  if (run.error) throw run.error;
  if (run.status !== 0 && run.status !== FINDINGS_STATUS) {
    throw new Error(`biome exited ${String(run.status)}: ${run.stderr.trim()}`);
  }
  return parseFindings(run);
}

export function lintSnapshot({ parentDir, config, copies, settings = [], biomeCmd }) {
  if (copies.length === 0) return [];
  const rootDir = fs.mkdtempSync(path.join(parentDir, "biome-snapshot-"));
  const removeSnapshot = () => fs.rmSync(rootDir, { recursive: true, force: true });
  process.on("exit", removeSnapshot);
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
    process.off("exit", removeSnapshot);
    removeSnapshot();
  }
}
