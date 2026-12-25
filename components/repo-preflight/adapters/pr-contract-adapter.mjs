import { resolveRepoPrContract } from "../../pr-convention-policy/describe-contract.mjs";
import { runPrPreflight } from "../../pr-convention-policy/pr-preflight.mjs";
import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "pr-contract";

export const prContractAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "pr"]),
  matchFiles: () => [],
  probeCapability: async () => ({ available: true }),
  describe: (repoContext) => {
    const resolved = resolveRepoPrContract({
      repoRoot: repoContext.repoRoot,
      ...(repoContext.policyPath ? { policyPath: repoContext.policyPath } : {}),
    });
    return {
      checkId: CHECK_ID,
      summary: "Pull request title, required sections, and issue linkage contract",
      contract: resolved.contract,
      automationSource: resolved.automationSource,
    };
  },
  run: async (_matchedFiles, repoContext) => {
    const resolved = resolveRepoPrContract({
      repoRoot: repoContext.repoRoot,
      ...(repoContext.policyPath ? { policyPath: repoContext.policyPath } : {}),
    });
    const findings = runPrPreflight({
      title: repoContext.title ?? "",
      body: repoContext.body ?? "",
      policy: resolved.effectivePolicy,
    });
    return findings.map((item) =>
      createDiagnostic({
        checkId: CHECK_ID,
        severity: "error",
        file: null,
        line: null,
        message: `[${item.rule}] ${item.field}: ${item.message}`,
        remediation:
          "Run 'node components/repo-preflight/cli.mjs describe --repo <dir>' (or 'pr-preflight describe' when installed) to inspect this repository's effective PR contract.",
      }),
    );
  },
});
