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

export function makeTestFinding({
  severity,
  file,
  line,
  name,
  kind,
  language = "config",
  message,
}) {
  return Object.freeze({
    rule: "cant-fail-test",
    severity,
    file,
    line,
    actual: 1,
    name,
    kind,
    language,
    message,
  });
}

function hasExemption(lines, lineIdx) {
  const current = lines[lineIdx] ?? "";
  const prev = lineIdx > 0 ? (lines[lineIdx - 1] ?? "") : "";
  return EXEMPTION_RE.test(current) || EXEMPTION_RE.test(prev);
}

const REQUIRED_PLAYWRIGHT_SETTINGS = [
  {
    name: "playwright.forbidOnly",
    kind: "only-not-forbidden",
    pattern: /\bforbidOnly\s*:\s*([^,\n}]+)/u,
    disabledMessage:
      "Playwright config disables forbidOnly (`false`). Fix: set forbidOnly to true. Not a fix: a variable that is false in CI.",
    omittedMessage:
      "Playwright config omits `forbidOnly`. Fix: add forbidOnly: true. Not a fix: a variable that is false in CI.",
  },
  {
    name: "playwright.failOnFlakyTests",
    kind: "flaky-passes-suite",
    pattern: /\bfailOnFlakyTests\s*:\s*([^,\n}]+)/u,
    disabledMessage:
      "Playwright config sets failOnFlakyTests to false. Fix: set it to true. Not a fix: a variable that is false in CI.",
    omittedMessage:
      "Playwright config omits `failOnFlakyTests`. Fix: add failOnFlakyTests: true. Not a fix: a variable that is false in CI.",
  },
];

function inspectPlaywrightLine({ file, severity, trimmed, lineNo, exempt, seenNames, findings }) {
  const retryMatch = /\bretries\s*:\s*(\d+)/u.exec(trimmed);
  if (retryMatch && Number.parseInt(retryMatch[1] ?? "0", 10) > 0 && !exempt) {
    findings.push(
      makeTestFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.retries",
        kind: "flaky-passes-suite",
        message: `Playwright config enables retries (${retryMatch[1] ?? "?"}), allowing flaky tests to pass silently. Fix: set retries to 0 and repair the flaky test. Not a fix: ${RETRY_DODGE}`,
      }),
    );
  }

  for (const { name, kind, pattern, disabledMessage: message } of REQUIRED_PLAYWRIGHT_SETTINGS) {
    const match = pattern.exec(trimmed);
    if (!match) continue;
    seenNames.add(name);
    if (/^false\b/u.test((match[1] ?? "").trim()) && !exempt) {
      findings.push(makeTestFinding({ severity, file, line: lineNo, name, kind, message }));
    }
  }
}

function scanPlaywrightConfig(file, content, severity) {
  const findings = [];
  const seenNames = new Set();
  const lines = content.split(/\r?\n/u);

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
    inspectPlaywrightLine({
      file,
      severity,
      trimmed,
      lineNo: i + 1,
      exempt: hasExemption(lines, i),
      seenNames,
      findings,
    });
  }

  if (EXEMPTION_RE.test(content)) return Object.freeze(findings);
  for (const { name, kind, omittedMessage: message } of REQUIRED_PLAYWRIGHT_SETTINGS) {
    if (seenNames.has(name)) continue;
    findings.push(makeTestFinding({ severity, file, line: 1, name, kind, message }));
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
        makeTestFinding({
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
