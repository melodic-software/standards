import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "vars-registry";
const RELEVANT_FILE_RE = /^(?:\.github\/(?:workflows|actions)\/|\.github\/repo-vars\.json$)/u;

let cachedEngine = null;

async function loadEngine() {
  if (cachedEngine === null) {
    cachedEngine = await import("../../configuration-switches/check-vars-registry.mjs");
  }
  return cachedEngine;
}

export const varsRegistryAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => RELEVANT_FILE_RE.test(file)),
  probeCapability: async () => ({ available: true }),
  describe: () => ({
    checkId: CHECK_ID,
    summary:
      "Verifies every vars.<NAME> reference is registered in standards or .github/repo-vars.json",
    fileGlobs: [".github/workflows/**", ".github/actions/**", ".github/repo-vars.json"],
  }),
  run: async (_matchedFiles, repoContext) => {
    const { scanVarsRegistry } = await loadEngine();
    const { findings } = await scanVarsRegistry({ root: repoContext.repoRoot });
    return findings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "error",
        file: item.file ?? null,
        line: item.line ?? null,
        message: `[${item.rule}] ${item.message}`,
        remediation:
          "Register repo-local variables in .github/repo-vars.json or org variables in standards components/configuration-switches/.",
      }),
    );
  },
});
