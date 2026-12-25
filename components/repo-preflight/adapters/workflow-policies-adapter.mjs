import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "workflow-policies";
const RELEVANT_FILE_RE =
  /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.github\/actions\/.+\/action\.ya?ml|\.github\/concurrency-policy\.json)$/u;

let cachedEngines = null;

async function loadEngines() {
  if (cachedEngines !== null) {
    return cachedEngines;
  }
  const [runnerPolicy, concurrencyPolicy] = await Promise.all([
    import("../../runner-policy/runner-policy.mjs"),
    import("../../concurrency-policy/concurrency-policy.mjs"),
  ]);
  cachedEngines = { runnerPolicy, concurrencyPolicy };
  return cachedEngines;
}

export const workflowPoliciesAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => RELEVANT_FILE_RE.test(file)),
  probeCapability: async () => {
    try {
      await loadEngines();
      return { available: true };
    } catch {
      return {
        available: false,
        reason: "workflow-policies dependencies (ajv/yaml) are unavailable",
        remediation: "Run 'npm ci' inside melodic-software/standards to enable workflow-policies.",
      };
    }
  },
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Runs standards runner-policy and concurrency-policy workflow audits",
    fileGlobs: [
      ".github/workflows/*.{yml,yaml}",
      ".github/actions/**/action.{yml,yaml}",
      ".github/concurrency-policy.json",
    ],
  }),
  run: async (matchedFiles, repoContext) => {
    const { runnerPolicy, concurrencyPolicy } = await loadEngines();
    const [runnerFindings, concurrencyFindings] = await Promise.all([
      runnerPolicy.auditRepository({ root: repoContext.repoRoot }),
      concurrencyPolicy.auditRepository({ root: repoContext.repoRoot }),
    ]);
    const matchedSet = new Set(matchedFiles);
    const concurrencyConfigChanged = matchedSet.has(".github/concurrency-policy.json");
    const keepRunner = (item) => !repoContext.changed || !item.file || matchedSet.has(item.file);
    const keepConcurrency = (item) =>
      !repoContext.changed || concurrencyConfigChanged || !item.file || matchedSet.has(item.file);

    const diagnostics = [];
    for (const item of runnerFindings.filter(keepRunner)) {
      diagnostics.push(
        createDiagnostic({
          checkId: CHECK_ID,
          severity: "error",
          file: item.file ?? null,
          line: null,
          message: `[runner-policy:${item.rule}] ${item.job ? `(${item.job}) ` : ""}${item.message}`,
          remediation:
            "Align workflow job/action references with components/runner-policy/policy.json.",
        }),
      );
    }
    for (const item of concurrencyFindings.filter(keepConcurrency)) {
      if (item.level === "info") {
        continue;
      }
      diagnostics.push(
        createDiagnostic({
          checkId: CHECK_ID,
          severity: "error",
          file: item.file ?? null,
          line: null,
          message: `[concurrency-policy:${item.rule}] ${item.message}`,
          remediation:
            "Declare canonical top-level concurrency block per components/concurrency-policy/README.md.",
        }),
      );
    }
    return diagnostics;
  },
});
