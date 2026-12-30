import { listFailuresInPackages } from "../go-analysis/go-packages.mjs";
import { selectProjectFiles } from "../lefthook/lib/static-analysis-scope.mjs";
import { listTrackedFiles } from "../max-file-lines/git-changes.mjs";
import { makeDiagnostic, makeNotCheckedDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "go-test";
const isGoFile = (file) => file.endsWith(".go");

export async function runGoTest({ repoRoot, files, env }) {
  const candidates = files ?? listTrackedFiles(repoRoot)?.map(({ file }) => file) ?? [];
  try {
    const failures = await listFailuresInPackages({
      root: repoRoot,
      files: selectProjectFiles(candidates.filter(isGoFile), repoRoot),
      env,
      // Why: golangci-lint runs vet too.
      command: ["go", "test", "-vet=off"],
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
    if (error.code !== "ENOENT") throw error;
    return [
      makeNotCheckedDiagnostic({
        checkId: CHECK_ID,
        message: "go is not on PATH, so the tests of the changed Go packages did not run.",
        remediation: "Install Go: https://go.dev/dl/",
      }),
    ];
  }
}
