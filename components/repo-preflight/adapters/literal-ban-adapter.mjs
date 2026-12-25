import { readFile } from "node:fs/promises";
import path from "node:path";

import { createDiagnostic } from "../contracts.mjs";

const CHECK_ID = "literal-ban";
const POLICY_DIR = path.resolve(import.meta.dirname, "../../literal-ban-policy");
const DEFAULT_POLICY_PATH = path.join(POLICY_DIR, "policy.json");
const MODEL_VERSION_POLICY_PATH = path.join(POLICY_DIR, "model-version.json");
const BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|ico|webp|pdf|zip|gz|tar|woff2?|ttf|eot|exe|dll|so|dylib)$/iu;

let cachedState = null;

async function loadEngineAndPolicies() {
  if (cachedState !== null) {
    return cachedState;
  }
  const [engine, defaultRaw, modelRaw] = await Promise.all([
    import("../../literal-ban-policy/check-literal-bans.mjs"),
    readFile(DEFAULT_POLICY_PATH, "utf8"),
    readFile(MODEL_VERSION_POLICY_PATH, "utf8"),
  ]);
  cachedState = {
    scanRepository: engine.scanRepository,
    policies: [
      engine.validatePolicy(JSON.parse(defaultRaw), DEFAULT_POLICY_PATH),
      engine.validatePolicy(JSON.parse(modelRaw), MODEL_VERSION_POLICY_PATH),
    ],
  };
  return cachedState;
}

export const literalBanAdapter = Object.freeze({
  id: CHECK_ID,
  profiles: Object.freeze(["fast", "full"]),
  surfaces: Object.freeze(["describe", "check"]),
  matchFiles: (files) => files.filter((file) => !BINARY_EXT_RE.test(file)),
  probeCapability: async () => ({ available: true }),
  describe: () => ({
    checkId: CHECK_ID,
    summary: "Scans changed files against standards literal-ban and model-version policies",
    fileGlobs: ["**/*"],
  }),
  run: async (matchedFiles, repoContext) => {
    const { scanRepository, policies } = await loadEngineAndPolicies();
    const results = await Promise.all(
      policies.map((policy) =>
        scanRepository({
          root: repoContext.repoRoot,
          policy,
          files: matchedFiles,
        }),
      ),
    );
    return results.flatMap(({ findings }) =>
      findings.map((item) =>
        createDiagnostic({
          checkId: CHECK_ID,
          severity: "error",
          file: item.file ?? null,
          line: item.line ?? null,
          message: `[${item.rule}] ${item.message}`,
          remediation: `See ${item.sourceStandard} for the required replacement.`,
        }),
      ),
    );
  },
});
