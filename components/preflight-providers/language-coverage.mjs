import { evaluateLanguageCoverage } from "../check-defaults/check-language-coverage.mjs";
import { makeDiagnostic } from "./diagnostic.mjs";

const CHECK_ID = "language-coverage";
const REMEDIATION =
  "Enroll the source extension in melodic-software/standards (components/check-defaults/language-coverage.json) or classify it as non-code data/asset.";

export async function runLanguageCoverage({ files }) {
  if (!Array.isArray(files) || files.length === 0) {
    return [];
  }
  const findings = evaluateLanguageCoverage({ files });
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
