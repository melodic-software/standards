import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "runner-roles";
const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

let cachedModule = null;

async function loadEngine() {
  if (cachedModule !== null) {
    return cachedModule;
  }
  cachedModule = await import("../../runner-roles/check-runner-roles.mjs");
  return cachedModule;
}

export const runnerRolesAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => WORKFLOW_FILE_RE.test(file)),
  probeCapability: async () => {
    try {
      await loadEngine();
      return { available: true };
    } catch {
      return {
        available: false,
        reason: "runner-roles YAML parser dependency is unavailable",
        remediation: "Run 'npm ci' inside melodic-software/standards to install yaml.",
      };
    }
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary:
      "Enforces runner roles, fallbacks, secrets, permissions, containers, and LIGHT timeouts",
    fileGlobs: [".github/workflows/*.{yml,yaml}"],
  }),
  run: async (matchedFiles, repoContext) => {
    const { checkRunnerRoles } = await loadEngine();
    const { findings } = checkRunnerRoles({
      root: repoContext.repoRoot,
      isPublic: repoContext.visibility === "public",
      checkVariables: false,
      strict: Boolean(repoContext.strict),
      files: matchedFiles,
    });
    return findings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "error",
        file: item.file ?? null,
        line: item.line ?? null,
        message: item.message,
        remediation: `Use \${{ vars.RUNNER_ROLE_<ROLE> || '<fallback>' }} matching components/runner-roles/runner-roles.json.`,
      }),
    );
  },
});
