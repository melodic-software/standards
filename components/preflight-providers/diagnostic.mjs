export const makeNotCheckedDiagnostic = ({
  checkId,
  rule = "tool-unavailable",
  message,
  remediation,
}) => makeDiagnostic({ checkId, rule, severity: "error", message, remediation });

export const makeUnfinishedDiagnostic = ({ checkId, rule, script, result }) =>
  makeDiagnostic({
    checkId,
    rule,
    message: `${script} did not finish (${result.signal ?? `exit ${result.status}`}): ${(result.stderr || result.stdout || "").trim()}`,
    remediation: "Correct the cause that the output names, then run the check again.",
  });

export const namesToolFailure = (stderrText) =>
  stderrText.includes(", so this change was not fully checked;");

export function makeDiagnostic({
  checkId,
  rule,
  severity = "error",
  file,
  line,
  message,
  remediation,
}) {
  const diagnostic = { checkId, severity, message };
  if (typeof rule === "string" && rule.length > 0) {
    diagnostic.rule = rule;
  }
  if (typeof file === "string" && file.length > 0) {
    diagnostic.file = file.replaceAll("\\", "/");
  }
  if (Number.isInteger(line) && line > 0) {
    diagnostic.line = line;
  }
  if (typeof remediation === "string" && remediation.length > 0) {
    diagnostic.remediation = remediation;
  }
  return diagnostic;
}

export function splitFinding(line, separator) {
  const [match, ...others] = line.matchAll(separator);
  if (!match || others.length > 0) {
    return { message: line.trim() };
  }
  return {
    file: line.slice(0, match.index),
    line: Number.parseInt(match[1], 10),
    message: line.slice(match.index + match[0].length),
  };
}

export function keepListedFiles(diagnostics, files) {
  const listedName = (file) => file.replaceAll("\\", "/").trim();
  const listed = new Set(files.map(listedName));
  return diagnostics.filter((item) => !item.file || listed.has(listedName(item.file)));
}

export function dedupeDiagnostics(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.file ?? ""}\0${item.line ?? ""}\0${item.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
}
