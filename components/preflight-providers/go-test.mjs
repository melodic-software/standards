import { existsSync } from "node:fs";
import path from "node:path";

import { listFailuresInPackages } from "../go-analysis/go-packages.mjs";
import { isInSkippedFolder } from "../lefthook/lib/static-analysis-scope.mjs";
import { listTrackedFiles } from "../max-file-lines/git-changes.mjs";
import { isRunCheckEnabled, loadRepoAutomation } from "./automation-config.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";
import manifest from "./manifest.json" with { type: "json" };

const CHECK_ID = "go-test";
const { timeoutSeconds } = manifest.providers.find(({ id }) => id === CHECK_ID);
// Why: only Go names the test that hangs, so its limit ends before the one of the whole check.
const TEST_TIMEOUT = `-timeout=${String(timeoutSeconds * 0.75)}s`;

export async function runGoTest({ repoRoot, files, env }) {
  if (!isRunCheckEnabled(loadRepoAutomation(repoRoot), "goTest")) return [];
  const candidates = files ?? listTrackedFiles(repoRoot)?.map(({ file }) => file) ?? [];
  // Why: a deleted file can break the tests that its package keeps.
  const isInPackage = (file) =>
    file.endsWith(".go") &&
    !isInSkippedFolder(file) &&
    existsSync(path.join(repoRoot, path.dirname(file)));
  try {
    const failures = await listFailuresInPackages({
      root: repoRoot,
      files: candidates.filter(isInPackage),
      env,
      // Why: golangci-lint runs vet too.
      command: ["go", "test", "-vet=off", TEST_TIMEOUT],
    });
    return failures.map(({ module, output }) =>
      makeDiagnostic({
        checkId: CHECK_ID,
        rule: "failed-test",
        message: `go test failed in ${module}:\n${output.trim()}`,
        remediation:
          "Correct the code, or the test if its expectation is wrong. Not a fix: a skipped or deleted test, or a weaker assertion.",
      }),
    );
  } catch (error) {
    if (error.code !== "ENOENT" || error.path !== "go") throw error;
    return [
      makeNotCheckedDiagnostic({
        checkId: CHECK_ID,
        message: "go is not on PATH, so the tests of the changed Go packages did not run.",
        remediation: "Install Go: https://go.dev/dl/",
      }),
    ];
  }
}
