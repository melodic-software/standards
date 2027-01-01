import { evaluateLanguageCoverage } from "../check-defaults/check-language-coverage.mjs";
import { keepPresentFiles } from "./automation-config.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "language-coverage";
const REMEDIATION =
  "Enroll the source extension in melodic-software/standards (components/check-defaults/language-coverage.json) or add it to exclude there with the reason why it needs no check. Give a script without an extension the extension of its language.";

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
      remediation: REMEDIATION,
    }),
  );
}
