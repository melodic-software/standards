import { evaluateLanguageCoverage } from "../check-defaults/check-language-coverage.mjs";
import { keepPresentFiles } from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "language-coverage";

export async function runLanguageCoverage({ repoRoot, files }) {
  if (!Array.isArray(files) || files.length === 0) {
    return [];
  }
  const { findings } = evaluateLanguageCoverage({
    files: keepPresentFiles(repoRoot, files),
    root: repoRoot,
  });
  return findings.map((item) =>
    makeDiagnostic({
      checkId: CHECK_ID,
      rule: item.rule,
      severity: "error",
      file: item.file,
      message: item.message,
    }),
  );
}
