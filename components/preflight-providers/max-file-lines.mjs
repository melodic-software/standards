import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { originRepository } from "../github-actions-conventions/origin-repository.mjs";
import {
  DEFAULT_CONFIG_REL,
  DEFAULT_POLICY_PATH,
  scanRepository,
  validateConfig,
  validatePolicy,
} from "../max-file-lines/check-max-file-lines.mjs";
import { TOO_LARGE } from "../max-file-lines/judge-size.mjs";
import { isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";
import { findBase, isFullRun } from "./git-base.mjs";

const CHECK_ID = "max-file-lines";
const DEFAULT_MODE = "enforcing";
const ADVISORY_MODE = "advisory";
const REMEDIATION =
  "Split the oversized file into cohesive modules instead of raising limits or adding exclusions.";

let cachedPolicy = null;

function loadDefaultPolicy() {
  if (cachedPolicy !== null) {
    return cachedPolicy;
  }
  cachedPolicy = validatePolicy(
    JSON.parse(readFileSync(DEFAULT_POLICY_PATH, "utf8")),
    DEFAULT_POLICY_PATH,
  );
  return cachedPolicy;
}

function loadRepoConfig(repoRoot, policy) {
  const fullPath = path.join(repoRoot, DEFAULT_CONFIG_REL);
  if (!existsSync(fullPath)) {
    return { config: undefined, configText: "" };
  }
  const configText = readFileSync(fullPath, "utf8");
  const config = validateConfig(JSON.parse(configText), { location: DEFAULT_CONFIG_REL, policy });
  return { config, configText };
}

function resolveMode(automation) {
  const raw = automation?.data?.checks?.runChecks?.maxFileLinesMode;
  return raw === ADVISORY_MODE ? ADVISORY_MODE : DEFAULT_MODE;
}

export async function runMaxFileLines({ repoRoot, files, baseRef, env }) {
  if (Array.isArray(files) && files.length === 0) {
    return [];
  }
  const automation = loadRepoAutomation(repoRoot);
  if (!isRunCheckEnabled(automation, "maxFileLines")) {
    return [];
  }
  if (!existsSync(path.join(repoRoot, ".git"))) {
    return [];
  }

  const policy = loadDefaultPolicy();
  const { config, configText } = loadRepoConfig(repoRoot, policy);
  const repository = String(env?.PREFLIGHT_REPOSITORY ?? "").trim() || originRepository(repoRoot);
  const { base, problems } = findBase({ checkId: CHECK_ID, repoRoot, baseRef, env });
  if (problems.length > 0) {
    return problems;
  }
  const mode = resolveMode(automation);
  const severity = mode === ADVISORY_MODE ? "warning" : "error";

  const scan = async (against) => {
    const { findings } = await scanRepository({
      root: repoRoot,
      policy,
      config,
      configText,
      repo: repository || null,
      baseRef: against,
      configRel: DEFAULT_CONFIG_REL,
    });
    return findings;
  };
  const introduced = await scan(base || null);
  const introducedIn = new Set(introduced.map(({ file }) => file));
  const old = isFullRun({ baseRef, env })
    ? (await scan(null)).filter(({ file }) => !introducedIn.has(file))
    : [];
  const findings = [
    ...introduced.map((item) => ({ ...item, severity })),
    ...old.map((item) => ({ ...item, severity: "warning" })),
  ];

  const matchedSet = Array.isArray(files) ? new Set(files) : null;
  const configChanged = matchedSet?.has(DEFAULT_CONFIG_REL) ?? false;

  return findings
    .filter(
      (item) => matchedSet === null || configChanged || !item.file || matchedSet.has(item.file),
    )
    .map((item) =>
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: item.rule || CHECK_ID,
        severity: item.severity,
        file: item.file,
        message: item.message,
        remediation: item.rule === TOO_LARGE ? undefined : REMEDIATION,
      }),
    );
}
