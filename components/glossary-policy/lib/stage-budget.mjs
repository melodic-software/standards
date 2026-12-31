import path from "node:path";

import { discoverGlossaryTargets } from "./discovery.mjs";

/** Why one file was left out. */
export const OMISSION_REASONS = Object.freeze({
  OUT_OF_SCOPE: "no-changed-file-in-directory",
  MISSING: "missing",
});

/** Outcome of the whole staging run. */
export const STAGE_REASONS = Object.freeze({
  COMPLETE: "complete",
  NO_GLOSSARIES: "no-glossaries",
});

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

/**
 * Stages, in order: the root glossary; the glossary map; then each canonical glossary whose
 * directory contains a changed file and each additional glossary that changed itself. With no
 * changedFiles, only the first two are staged.
 */
export async function stageGlossaries({ trackedPaths, changedFiles, config, readFilePort }) {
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

  async function stageFile(filePath) {
    const content = tracked.has(filePath) ? await readFilePort(filePath) : null;
    if (content === null) {
      omitted.push({ path: filePath, reason: OMISSION_REASONS.MISSING });
      return;
    }
    staged.push({ path: filePath, content });
  }

  if (tracked.has(rootPath)) {
    await stageFile(rootPath);
  }
  if (hasMap) {
    await stageFile(mapPath);
  }
  const canonicalSet = new Set(canonicalGlossaries);
  for (const filePath of contextPaths) {
    if (isInScope(filePath, changedFiles ?? [], canonicalSet.has(filePath))) {
      await stageFile(filePath);
    } else {
      omitted.push({ path: filePath, reason: OMISSION_REASONS.OUT_OF_SCOPE });
    }
  }

  const isEmpty = staged.length === 0 && omitted.length === 0;
  const reason = isEmpty ? STAGE_REASONS.NO_GLOSSARIES : STAGE_REASONS.COMPLETE;
  return { staged, telemetry: { included: staged.map((item) => item.path), omitted, reason } };
}
