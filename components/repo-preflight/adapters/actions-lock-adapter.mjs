import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "actions-lock";
const RELEVANT_FILE_RE =
  /^(?:\.github\/workflows\/(?:[^/]+\.ya?ml|actions\.lock)|\.github\/actions\/.+\/action\.ya?ml)$/u;

let cachedModule = null;

async function loadEngine() {
  if (cachedModule !== null) {
    return cachedModule;
  }
  cachedModule = await import("../../actions-lock/verify-actions-lock.mjs");
  return cachedModule;
}

export const actionsLockAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => RELEVANT_FILE_RE.test(file)),
  probeCapability: async () => {
    try {
      await loadEngine();
      return { available: true };
    } catch {
      return {
        available: false,
        reason: "actions-lock YAML parser dependency is unavailable",
        remediation: "Run 'npm ci' inside melodic-software/standards to install yaml.",
      };
    }
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Verifies .github/workflows/actions.lock against workflow and composite action refs",
    fileGlobs: [
      ".github/workflows/*.{yml,yaml}",
      ".github/workflows/actions.lock",
      ".github/actions/**/action.{yml,yaml}",
    ],
  }),
  run: async (_matchedFiles, repoContext) => {
    const { verifyActionsLock } = await loadEngine();
    const result = verifyActionsLock({
      repoRoot: repoContext.repoRoot,
      requireLockfile: false,
    });
    if (result.status === "skipped") {
      return [];
    }
    return result.findings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "error",
        file: item.file ?? null,
        line: null,
        message: item.message,
        remediation: "Run 'gh actions-lock --no-narrow --no-interactive' to refresh actions.lock.",
      }),
    );
  },
});
