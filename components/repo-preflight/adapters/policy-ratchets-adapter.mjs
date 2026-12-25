import { existsSync } from "node:fs";
import path from "node:path";

import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "policy-ratchets";

let cachedEngine = null;

async function loadEngine() {
  if (cachedEngine === null) {
    cachedEngine = await import("../../policy-ratchets/check-policy-ratchets.mjs");
  }
  return cachedEngine;
}

export const policyRatchetsAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => [...files],
  probeCapability: async (repoContext = {}) => {
    if (repoContext.repoRoot && !existsSync(path.join(repoContext.repoRoot, ".git"))) {
      return {
        available: false,
        reason: "policy-ratchets requires a git repository",
        remediation: "Initialize or run inside a git working tree.",
      };
    }
    return { available: true };
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary:
      "Runs repository policy ratchets (workflow if-complexity, suppressions, bidi, unwired tests)",
    fileGlobs: ["**/*"],
  }),
  run: async (matchedFiles, repoContext) => {
    const { runPolicyRatchets } = await loadEngine();
    await new Promise((resolve) => setImmediate(resolve));
    const evaluation = runPolicyRatchets({
      rootDir: repoContext.repoRoot,
      files: matchedFiles,
      baseRef: repoContext.baseRef ?? "",
    });
    const blocking = evaluation.blockingFindings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "error",
        file: item.file ?? null,
        line: item.line ?? null,
        message: `[${item.rule}] ${item.message}`,
        remediation: "Address the ratchet finding directly instead of widening thresholds.",
      }),
    );
    const advisory = evaluation.advisoryFindings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "warning",
        file: item.file ?? null,
        line: item.line ?? null,
        message: `[${item.rule}] ${item.message}`,
        remediation: "",
      }),
    );
    return [...blocking, ...advisory];
  },
});
