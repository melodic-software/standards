import { SKIPPED_PATH_RE } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { TEST_FILE_PATTERNS } from "./test-files.mjs";

export const EXEMPTION_RE = /(?:cant-fail-ok|audit-ignore)\s*:/u;

const RETRY_DODGE = "retrying from the command line or a variable, or an exemption comment.";

const PLAYWRIGHT_CFG_RE = /(?:^|\/)playwright\.config\.[cm]?[jt]s$/u;
const VITEST_CFG_RE = /(?:^|\/)vitest\.config\.[cm]?[jt]s$/u;
const JEST_CFG_RE = /(?:^|\/)jest\.(?:config|setup)\.[cm]?[jt]s$/u;
const PYTEST_CFG_RE = /(?:^|\/)(?:pytest\.ini|pyproject\.toml|tox\.ini|setup\.cfg)$/u;

const EXEMPTIBLE_RES = [
  ...Object.values(TEST_FILE_PATTERNS),
  PLAYWRIGHT_CFG_RE,
  VITEST_CFG_RE,
  JEST_CFG_RE,
  PYTEST_CFG_RE,
];

export const isExemptible = (file) =>
  !SKIPPED_PATH_RE.test(file) && EXEMPTIBLE_RES.some((pattern) => pattern.test(file));

function buildConfigFinding({ severity, file, line, name, kind, message }) {
  return Object.freeze({
    rule: "cant-fail-test",
    severity,
    file,
    line,
    actual: 1,
    name,
    kind,
    language: "config",
    message,
  });
}

function hasExemption(lines, lineIdx) {
  const current = lines[lineIdx] ?? "";
  const prev = lineIdx > 0 ? (lines[lineIdx - 1] ?? "") : "";
  return EXEMPTION_RE.test(current) || EXEMPTION_RE.test(prev);
}

function inspectPlaywrightLine({ file, severity, trimmed, lineNo, exempt, findings }) {
  const retryMatch = /\bretries\s*:\s*(\d+)/u.exec(trimmed);
  if (retryMatch && Number.parseInt(retryMatch[1] ?? "0", 10) > 0 && !exempt) {
    findings.push(
      buildConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.retries",
        kind: "flaky-passes-suite",
        message: `Playwright config enables retries (${retryMatch[1] ?? "?"}), allowing flaky tests to pass silently. Fix: set retries to 0 and repair the flaky test. Not a fix: ${RETRY_DODGE}`,
      }),
    );
  }

  const forbidMatch = /\bforbidOnly\s*:\s*([^,\n}]+)/u.exec(trimmed);
  const sawForbidOnly = Boolean(forbidMatch);
  if (forbidMatch && /^false\b/u.test((forbidMatch[1] ?? "").trim()) && !exempt) {
    findings.push(
      buildConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message:
          "Playwright config disables forbidOnly (`false`). Fix: set forbidOnly to true. Not a fix: a variable that is false in CI.",
      }),
    );
  }

  const flakyMatch = /\bfailOnFlakyTests\s*:\s*([^,\n}]+)/u.exec(trimmed);
  const sawFailOnFlaky = Boolean(flakyMatch);
  if (flakyMatch && /^false\b/u.test((flakyMatch[1] ?? "").trim()) && !exempt) {
    findings.push(
      buildConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message:
          "Playwright config sets failOnFlakyTests to false. Fix: set it to true. Not a fix: a variable that is false in CI.",
      }),
    );
  }

  return { sawForbidOnly, sawFailOnFlaky };
}

function scanPlaywrightConfig(file, content, severity) {
  const findings = [];
  const lines = content.split(/\r?\n/u);
  let hasForbidOnly = false;
  let hasFailOnFlaky = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
    const seen = inspectPlaywrightLine({
      file,
      severity,
      trimmed,
      lineNo: i + 1,
      exempt: hasExemption(lines, i),
      findings,
    });
    if (seen.sawForbidOnly) hasForbidOnly = true;
    if (seen.sawFailOnFlaky) hasFailOnFlaky = true;
  }

  if (!hasForbidOnly && !EXEMPTION_RE.test(content)) {
    findings.push(
      buildConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message:
          "Playwright config omits `forbidOnly`. Fix: add forbidOnly: true. Not a fix: a variable that is false in CI.",
      }),
    );
  }
  if (!hasFailOnFlaky && !EXEMPTION_RE.test(content)) {
    findings.push(
      buildConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message:
          "Playwright config omits `failOnFlakyTests`. Fix: add failOnFlakyTests: true. Not a fix: a variable that is false in CI.",
      }),
    );
  }
  return Object.freeze(findings);
}

const NUMERIC_RETRY_SPECS = [
  [
    VITEST_CFG_RE,
    /\bretry\s*:\s*(\d+)/u,
    "vitest.retry",
    `Vitest config enables \`retry\`, masking flaky failures. Fix: remove it and repair the flaky test. Not a fix: ${RETRY_DODGE}`,
  ],
  [
    JEST_CFG_RE,
    /\bretryTimes\s*\(\s*(\d+)/u,
    "jest.retryTimes",
    `Jest config enables \`jest.retryTimes()\`, masking flaky failures. Fix: remove it and repair the flaky test. Not a fix: ${RETRY_DODGE}`,
  ],
  [
    PYTEST_CFG_RE,
    /--reruns(?:=|\s+)(\d+)/u,
    "pytest.reruns",
    `Pytest configuration enables \`--reruns\`, masking flaky failures. Fix: remove it and repair the flaky test. Not a fix: ${RETRY_DODGE}`,
  ],
];

export function scanRunnerConfigFile(file, content, severity) {
  if (PLAYWRIGHT_CFG_RE.test(file)) {
    return scanPlaywrightConfig(file, content, severity);
  }
  const spec = NUMERIC_RETRY_SPECS.find(([re]) => re.test(file));
  if (!spec) return Object.freeze([]);
  const [, pattern, settingName, message] = spec;
  const findings = [];
  const lines = content.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const match = pattern.exec(lines[i] ?? "");
    if (!match || hasExemption(lines, i)) continue;
    if (Number.parseInt(match[1] ?? "0", 10) > 0) {
      findings.push(
        buildConfigFinding({
          severity,
          file,
          line: i + 1,
          name: settingName,
          kind: "flaky-passes-suite",
          message,
        }),
      );
    }
  }
  return Object.freeze(findings);
}
