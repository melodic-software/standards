import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import process from "node:process";

import { CHECK_WITHOUT_FORMATTER, resolveBiome } from "./biome-findings.mjs";
import { findRepositoryFile, RepositoryFileError, writeLayeredConfig } from "./biome-layers.mjs";
import { NOT_CHECKED_STATUS, refuseNewFindings } from "./biome-lint-staged.mjs";
import { readCommitPolicy, readWorktreePolicy } from "./biome-policy.mjs";
import { spawnTool } from "./spawn-tool.mjs";
import { listCommitExclusions, listWorktreeExclusions } from "./static-analysis-scope.mjs";

const STANDARDS_ROOT = path.resolve(import.meta.dirname, "../../..");
const BIOME_MISSING_STATUS = 127;
const SIGNAL_STATUS_BASE = 128;
const LAYERED_POLICIES = new Set(["enforced", "new-errors"]);

const STEPS = {
  format: {
    readPolicy: readCommitPolicy,
    readExclusions: listCommitExclusions,
    layers: { withLintRules: false },
    layeredWords: ["--css-linter-enabled=false", "--html-linter-enabled=false"],
  },
  lint: {
    readPolicy: readCommitPolicy,
    readExclusions: listCommitExclusions,
    layers: { withComplexity: process.env.HOOK_BIOME_COMPLEXITY_DISABLED !== "true" },
    layeredCommand: CHECK_WITHOUT_FORMATTER,
    layeredWords: ["--error-on-warnings"],
    comparesWithLastCommit: true,
  },
  command: {
    readPolicy: readWorktreePolicy,
    readExclusions: listWorktreeExclusions,
    layers: { withComplexity: true },
    refusesUnpinned: true,
  },
};

const [caller, stepName, command, ...words] = process.argv.slice(2);
const launcher = process.env.BIOME_BIN;

const say = (message) => process.stderr.write(`${caller}: ${message}\n`);

function toStatus({ status, signal, error }) {
  if (error) throw error;
  return status ?? SIGNAL_STATUS_BASE + constants.signals[signal];
}

function readPin(file) {
  if (!existsSync(file)) return "";
  const { dependencies, devDependencies } = JSON.parse(readFileSync(file, "utf8"));
  const version = { ...dependencies, ...devDependencies }["@biomejs/biome"];
  return /^\d+\.\d+\.\d+$/u.test(version ?? "") ? version : "";
}

function readVersion(biome) {
  const { stdout } = spawnTool(biome, ["--version"], { encoding: "utf8" });
  return (stdout ?? "").replace(/^Version: */u, "").trim();
}

function reportUnpinned(installed) {
  const pinned = readPin("package.json");
  if (pinned === "" || pinned === installed) return false;
  say(
    `this clone runs Biome ${installed} (${launcher}), but package.json pins ${pinned}. Run: npm ci. Not a fix: editing biome.json or the pin, or skipping this check.`,
  );
  return true;
}

function explainConfigError(biome, configWords) {
  const { stdout, stderr } = spawnTool(
    biome,
    ["format", ...configWords, "--stdin-file-path=probe.json"],
    { encoding: "utf8", input: "" },
  );
  if (!`${stdout}${stderr}`.includes("configuration resulted in errors")) return;
  const installed = readVersion(biome);
  if (reportUnpinned(installed)) return;
  const needed = readPin(path.join(STANDARDS_ROOT, "package.json"));
  if (configWords.length > 0 && needed !== "" && needed !== installed) {
    const pinFirst = readPin("package.json")
      ? `pin @biomejs/biome ${needed} in package.json, then `
      : "";
    say(
      `this is Biome ${installed} (${launcher}), but the organization's rules need ${needed}. Fix: ${pinFirst}install Biome ${needed} (https://biomejs.dev/guides/getting-started/). Not a fix: editing biome.json or bypassing the hook.`,
    );
    return;
  }
  say(
    `Biome ${installed} (${launcher}) rejects its configuration; its error is above. Fix: correct the configuration file that it names. Not a fix: deleting that file or bypassing the hook.`,
  );
}

function startBiome({ biome, step, configWords }) {
  const { layeredCommand = [command], layeredWords = [] } = configWords.length > 0 ? step : {};
  const status = toStatus(
    spawnTool(
      biome,
      [...layeredCommand, ...configWords, ...layeredWords, "--no-errors-on-unmatched", ...words],
      { stdio: "inherit" },
    ),
  );
  if (status !== 0) explainConfigError(biome, configWords);
  return status;
}

function runWithSharedRules({ biome, step, policy }) {
  const gitDir = execFileSync("git", ["rev-parse", "--path-format=relative", "--git-dir"], {
    encoding: "utf8",
  }).trim();
  const folder = mkdtempSync(`${gitDir}/biome-hook.`);
  const configPath = `${folder}/biome.json`;
  const configWords = [`--config-path=${configPath}`];
  try {
    writeLayeredConfig({
      repositoryRoot: process.cwd(),
      configPath,
      excludedGlobs: step.readExclusions("biome"),
      ...step.layers,
    });
    if (!step.comparesWithLastCommit || policy !== "new-errors") {
      return startBiome({ biome, step, configWords });
    }
    const files = words.filter((word) => !word.startsWith("--"));
    const status = refuseNewFindings({ files, layeredConfig: configPath, biomeCmd: biome });
    if (status === NOT_CHECKED_STATUS) explainConfigError(biome, configWords);
    return status;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function findSkipReason(policy) {
  const isOff = "the automation.json settings do not enforce Biome";
  if (policy === "off") return isOff;
  if (LAYERED_POLICIES.has(policy) || findRepositoryFile(".")) return null;
  return `${isOff} and this repository has no biome.json or biome.jsonc`;
}

function runStep(step) {
  const policy = step.readPolicy();
  const skipReason = findSkipReason(policy);
  if (skipReason !== null) {
    say(`skipped, because ${skipReason}.`);
    return 0;
  }
  if (!launcher) return BIOME_MISSING_STATUS;
  const biome = resolveBiome(".", launcher);
  if (step.refusesUnpinned && readPin("package.json") && reportUnpinned(readVersion(biome))) {
    return 1;
  }
  return LAYERED_POLICIES.has(policy)
    ? runWithSharedRules({ biome, step, policy })
    : startBiome({ biome, step, configWords: [] });
}

// Why: with a handler, a signal waits for Biome to end, so the configuration in the Git directory is removed first.
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  process.on(signal, () => process.exit(SIGNAL_STATUS_BASE + constants.signals[signal]));
}

try {
  process.exitCode = runStep(STEPS[stepName]);
} catch (error) {
  if (error instanceof RepositoryFileError) process.stderr.write(`${error.message}\n`);
  else say(error.message);
  process.exitCode = 1;
}
