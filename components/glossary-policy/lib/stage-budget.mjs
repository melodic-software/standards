// Glossary staging for review tools: picks what fits a byte budget. All reads go through
// the injected readFilePort, which takes repo-relative paths and returns null for none.
import path from "node:path";

import { discoverGlossaryTargets } from "./discovery.mjs";
import { extractMapSections } from "./parse-map.mjs";

export const STAGE_MODES = Object.freeze({
  FULL: "full",
  COMPACT: "compact",
});

/** Why one file was left out. */
export const OMISSION_REASONS = Object.freeze({
  OUT_OF_SCOPE: "no-changed-file-in-directory",
  MISSING: "missing",
  OVER_FILE_BUDGET: "over-file-budget",
  OVER_TOTAL_BUDGET: "over-total-budget",
});

/** Outcome of the whole staging run. OUT_OF_SCOPE omissions do not limit a run. */
export const STAGE_REASONS = Object.freeze({
  COMPLETE: "complete",
  BUDGET_LIMITED: "budget-limited",
  NO_GLOSSARIES: "no-glossaries",
});

const BUDGET_REASONS = new Set([
  OMISSION_REASONS.OVER_FILE_BUDGET,
  OMISSION_REASONS.OVER_TOTAL_BUDGET,
]);

// Why: a canonical glossary covers its directory; an additional page covers only itself.
function isInScope(filePath, changedFiles, coversDirectory) {
  if (changedFiles.includes(filePath)) {
    return true;
  }
  if (!coversDirectory) {
    return false;
  }
  const dir = path.posix.dirname(filePath);
  return changedFiles.some((changed) => dir === "." || changed.startsWith(`${dir}/`));
}

function overBudgetReason(content, fileBudget, remaining) {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > fileBudget) {
    return OMISSION_REASONS.OVER_FILE_BUDGET;
  }
  return bytes > remaining ? OMISSION_REASONS.OVER_TOTAL_BUDGET : null;
}

/**
 * Stages, in order: the root glossary; the glossary map, whole or else only its Contexts
 * and Relationships sections; then each canonical glossary whose directory contains a
 * changed file and each additional glossary that changed itself. With no changedFiles, only
 * the first two are staged.
 */
export async function stageGlossaries({
  trackedPaths,
  changedFiles,
  config,
  readFilePort,
  maxTotalBytes = config.maxTotalBytes,
}) {
  const tracked = new Set(trackedPaths);
  const { canonicalGlossaries, additionalGlossaries, mapPath, hasMap } = discoverGlossaryTargets(
    tracked,
    config,
  );
  const rootPath = config.glossaryFileName;
  const contextPaths = [...new Set([...canonicalGlossaries, ...additionalGlossaries])]
    .filter((file) => file !== rootPath && file !== mapPath)
    .sort((a, b) => a.localeCompare(b));
  const staged = [];
  const omitted = [];
  let bytesUsed = 0;

  async function stageFile(filePath, fileBudget, compact) {
    const content = tracked.has(filePath) ? await readFilePort(filePath) : null;
    if (content === null) {
      omitted.push({ path: filePath, reason: OMISSION_REASONS.MISSING });
      return;
    }
    const remaining = maxTotalBytes - bytesUsed;
    let candidate = { path: filePath, content, mode: STAGE_MODES.FULL };
    let reason = overBudgetReason(content, fileBudget, remaining);
    const compacted = reason && compact ? compact(content) : null;
    if (compacted !== null) {
      candidate = { path: filePath, content: compacted, mode: STAGE_MODES.COMPACT };
      reason = overBudgetReason(compacted, fileBudget, remaining);
    }
    if (reason) {
      omitted.push({ path: filePath, reason });
      return;
    }
    staged.push(candidate);
    bytesUsed += Buffer.byteLength(candidate.content, "utf8");
  }

  if (tracked.has(rootPath)) {
    await stageFile(rootPath, config.maxBytes);
  }
  if (hasMap) {
    await stageFile(mapPath, config.mapMaxBytes, (content) =>
      extractMapSections({ content, config }),
    );
  }
  const canonicalSet = new Set(canonicalGlossaries);
  for (const filePath of contextPaths) {
    if (isInScope(filePath, changedFiles ?? [], canonicalSet.has(filePath))) {
      await stageFile(filePath, config.maxBytes);
    } else {
      omitted.push({ path: filePath, reason: OMISSION_REASONS.OUT_OF_SCOPE });
    }
  }

  let reason = STAGE_REASONS.COMPLETE;
  if (omitted.some((item) => BUDGET_REASONS.has(item.reason))) {
    reason = STAGE_REASONS.BUDGET_LIMITED;
  } else if (staged.length === 0 && omitted.length === 0) {
    reason = STAGE_REASONS.NO_GLOSSARIES;
  }
  return {
    staged,
    telemetry: { included: staged.map((item) => item.path), omitted, bytesUsed, reason },
  };
}
