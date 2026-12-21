import {
  decodeBuffer,
  isKnownTextPath,
  isValidUtf8,
  scanText,
} from "../../bidi-unicode/check-bidi-unicode.mjs";

const BYTES_PER_KB = 1024;
const OPEN_NEST = new Set(["(", "[", "{"]);
const CLOSE_NEST = new Set([")", "]", "}"]);
const DEEP_PARENT_TRAVERSAL_RE = /(?:\.\.[\\/]){3,}/gu;
const SOURCE_OR_CONFIG_EXT_RE = /\.(?:[cm]?js|[cm]?ts|py|go|sh|bash|ps1|ya?ml|json)$/u;
const SKIP_SCAN_PATH_RE = /(?:^|\/)(?:node_modules|vendor|fixtures|testdata|__snapshots__)\//u;
const SKIP_SCAN_FILE_RE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|packages\.lock\.json)$/u;
const CAPABILITY_SPOKE_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/README\.md$/u;
const CAPABILITY_DOC_RE = /^packages\/automation-core\/src\/capabilities\/[^/]+\/[^/]+\.md$/u;
const EXEMPTION_RE = /(?:cant-fail-ok|audit-ignore)\s*:/u;
const PLAYWRIGHT_CFG_RE = /(?:^|\/)playwright\.config\.[cm]?[jt]s$/u;
const VITEST_CFG_RE = /(?:^|\/)vitest\.config\.[cm]?[jt]s$/u;
const JEST_CFG_RE = /(?:^|\/)jest\.(?:config|setup)\.[cm]?[jt]s$/u;
const PYTEST_CFG_RE = /(?:^|\/)(?:pytest\.ini|pyproject\.toml|tox\.ini|setup\.cfg)$/u;

const BINARY_EXTENSIONS = new Set([
  ".7z",
  ".a",
  ".avif",
  ".bin",
  ".bmp",
  ".bz2",
  ".class",
  ".db",
  ".deb",
  ".dll",
  ".dmg",
  ".doc",
  ".docx",
  ".dylib",
  ".ear",
  ".eot",
  ".exe",
  ".gif",
  ".gz",
  ".heic",
  ".ico",
  ".idx",
  ".jar",
  ".jpeg",
  ".jpg",
  ".lib",
  ".lockb",
  ".mov",
  ".mp3",
  ".mp4",
  ".msi",
  ".nupkg",
  ".o",
  ".obj",
  ".odp",
  ".ods",
  ".odt",
  ".otf",
  ".pack",
  ".parquet",
  ".pb",
  ".pdb",
  ".pdf",
  ".pkg",
  ".pkl",
  ".png",
  ".ppt",
  ".pptx",
  ".pyc",
  ".pyo",
  ".rar",
  ".rpm",
  ".snupkg",
  ".so",
  ".sqlite",
  ".tar",
  ".tgz",
  ".tif",
  ".tiff",
  ".ttf",
  ".war",
  ".wasm",
  ".wav",
  ".webp",
  ".whl",
  ".woff",
  ".woff2",
  ".xls",
  ".xlsx",
  ".xz",
  ".zip",
  ".zst",
]);

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

function fileExtensionLower(filePath) {
  const normalized = normalizePath(filePath);
  const slash = normalized.lastIndexOf("/");
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(fileExtensionLower(filePath));
}

export { isKnownTextPath };

export function decodeBidiCandidateBytes(bytes) {
  return decodeBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

function hasUtf16Bom(bytes) {
  return (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  );
}

function globToRegExp(glob) {
  const pattern = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/gu, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${pattern}$`, "u");
}

function countPhysicalLines(text) {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/gu, "\n").replace(/\n$/u, "");
  return normalized.length === 0 ? 0 : normalized.split("\n").length;
}

function resolveBudgetTarget(normalizedPath, budgetsKb) {
  if (
    normalizedPath === "AGENTS.md" ||
    normalizedPath === "CLAUDE.md" ||
    normalizedPath.endsWith("/AGENTS.md")
  ) {
    const exact = budgetsKb[normalizedPath];
    return {
      limitKb: exact ?? budgetsKb["AGENTS.md"],
      category: exact === undefined ? "AGENTS.md" : normalizedPath,
    };
  }
  if (CAPABILITY_SPOKE_RE.test(normalizedPath)) {
    return { limitKb: budgetsKb.spokes, category: "spokes" };
  }
  if (
    /^\.github\/prompts\/[^/]+\.md$/u.test(normalizedPath) ||
    (CAPABILITY_DOC_RE.test(normalizedPath) && !normalizedPath.endsWith("/README.md"))
  ) {
    return { limitKb: budgetsKb.prompts, category: "prompts" };
  }
  if (typeof budgetsKb[normalizedPath] === "number") {
    return { limitKb: budgetsKb[normalizedPath], category: normalizedPath };
  }
  return { limitKb: undefined, category: "" };
}

function resolveExactBudget(normalizedPath, contextBudgets) {
  if (!contextBudgets || typeof contextBudgets !== "object") return null;
  if (contextBudgets[normalizedPath]) {
    return { category: normalizedPath, rule: contextBudgets[normalizedPath] };
  }
  if (normalizedPath.endsWith("/AGENTS.md") && contextBudgets["AGENTS.md"]) {
    return { category: "AGENTS.md", rule: contextBudgets["AGENTS.md"] };
  }
  return null;
}

function evaluateExactBudget(normalized, content, actualBytes, exact) {
  const hits = [];
  const { maxBytes, maxLines } = exact.rule;
  if (typeof maxBytes === "number" && maxBytes >= 1 && actualBytes > maxBytes) {
    hits.push({
      rule: "context-budget",
      severity: "error",
      file: normalized,
      actualBytes,
      maxBytes,
      message: `${exact.category} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes`,
    });
  }
  if (typeof maxLines === "number" && maxLines >= 1) {
    const actualLines = countPhysicalLines(content);
    if (actualLines > maxLines) {
      hits.push({
        rule: "context-budget",
        severity: "error",
        file: normalized,
        actualBytes,
        actualLines,
        maxLines,
        message: `${exact.category} line budget exceeded: ${String(actualLines)} lines > ${String(maxLines)} lines`,
      });
    }
  }
  return hits;
}

export function evaluateContextBudgets(files, budgetsKb = {}, contextBudgets = {}) {
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    const actualBytes = Buffer.byteLength(file.content, "utf8");
    const exact = resolveExactBudget(normalized, contextBudgets);
    if (exact) {
      findings.push(...evaluateExactBudget(normalized, file.content, actualBytes, exact));
      continue;
    }
    const target = resolveBudgetTarget(normalized, budgetsKb);
    if (typeof target.limitKb !== "number" || target.limitKb < 1) continue;
    const maxBytes = target.limitKb * BYTES_PER_KB;
    if (actualBytes > maxBytes) {
      findings.push({
        rule: "context-budget",
        severity: "error",
        file: normalized,
        actualBytes,
        maxBytes,
        message: `${target.category} budget exceeded: ${String(actualBytes)} bytes > ${String(maxBytes)} bytes (${String(target.limitKb)} KB)`,
      });
    }
  }
  return findings;
}

function scanSingleBidiEntry(entry, { severity, gitBinaryPaths, excludeMatchers }) {
  const normalized = normalizePath(entry.path);
  if (excludeMatchers.some((re) => re.test(normalized)) || isBinaryPath(normalized)) return [];
  const knownText = isKnownTextPath(normalized);
  if (!knownText && gitBinaryPaths.has(normalized)) return [];
  const bytes = entry.bytes ?? null;
  const text = bytes ? decodeBidiCandidateBytes(bytes) : (entry.content ?? "");
  const hits = scanText(text, normalized).map((hit) => ({
    rule: "bidi-unicode",
    severity,
    file: normalized,
    line: hit.line,
    column: hit.column,
    codePoint: hit.codePoint,
    category: hit.category,
    message: `${hit.category} (${hit.codePoint}) detected at line ${String(hit.line)}, column ${String(hit.column)}`,
  }));
  if (bytes && !knownText && !hasUtf16Bom(bytes) && !isValidUtf8(bytes)) {
    hits.push({
      rule: "bidi-unicode",
      severity,
      file: normalized,
      line: 1,
      column: 1,
      codePoint: "non-UTF-8",
      category: "unclassified-non-utf8",
      message: "unclassified non-UTF-8 file bytes detected",
    });
  }
  return hits;
}

export function evaluateBidiUnicode(
  files,
  mode = "error",
  gitBinaryPaths = new Set(),
  excludePaths = [],
) {
  if (mode === "off") return [];
  const ctx = {
    severity: mode === "warn" ? "warning" : "error",
    gitBinaryPaths,
    excludeMatchers: excludePaths.map(globToRegExp),
  };
  return files.flatMap((entry) => scanSingleBidiEntry(entry, ctx));
}

function stepQuotedText(text, openIndex, quote) {
  let chunk = quote;
  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    chunk += ch;
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      chunk += text[i] ?? "";
    } else if (ch === quote) {
      return { chunk, endIndex: i };
    }
  }
  return { chunk, endIndex: text.length - 1 };
}

function isDefaultValueAssign(trimmed, index) {
  if (trimmed[index] !== "=") return false;
  const next = trimmed[index + 1] ?? "";
  if (next === "=" || next === ">") return false;
  return !"=!<>&|+-*/%^".includes(trimmed[index - 1] ?? "");
}

function stepZeroDepthParamChar(trimmed, i, state, parts) {
  const ch = trimmed[i] ?? "";
  if (state.angleDepth === 0 && isDefaultValueAssign(trimmed, i)) {
    state.inDefaultValue = true;
    return false;
  }
  if (ch === "<" && !state.inDefaultValue) {
    state.angleDepth += 1;
    return false;
  }
  if (ch === ">" && state.angleDepth > 0) {
    state.angleDepth -= 1;
    return false;
  }
  if (ch === "," && state.angleDepth === 0) {
    if (state.current.trim() !== "") parts.push(state.current.trim());
    state.current = "";
    state.inDefaultValue = false;
    return true;
  }
  return false;
}

function stepTopLevelParamChar(trimmed, i, state, parts) {
  const ch = trimmed[i] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") {
    const lit = stepQuotedText(trimmed, i, ch);
    state.current += lit.chunk;
    return lit.endIndex;
  }
  if (ch === "=" && trimmed[i + 1] === ">") {
    state.current += "=>";
    return i + 1;
  }
  if (OPEN_NEST.has(ch)) state.nestDepth += 1;
  else if (CLOSE_NEST.has(ch)) state.nestDepth = Math.max(0, state.nestDepth - 1);
  else if (state.nestDepth === 0 && stepZeroDepthParamChar(trimmed, i, state, parts)) {
    return i;
  }
  state.current += ch;
  return i;
}

function splitTopLevelParams(trimmed) {
  const parts = [];
  const state = { nestDepth: 0, angleDepth: 0, inDefaultValue: false, current: "" };
  for (let i = 0; i < trimmed.length; i += 1) {
    i = stepTopLevelParamChar(trimmed, i, state, parts);
  }
  if (state.current.trim() !== "") parts.push(state.current.trim());
  return parts;
}

function countParameters(paramText, isPython) {
  const trimmed = paramText.trim();
  if (trimmed === "") return 0;
  return splitTopLevelParams(trimmed).filter(
    (p) => p !== "/" && p !== "*" && !(isPython && /^(?:self|cls)(?:\s*[:=].*)?$/u.test(p)),
  ).length;
}

function advanceIgnoredParamSpan(line, col, state) {
  const ch = line[col] ?? "";
  const next = line[col + 1] ?? "";
  if (state.inBlockComment) {
    if (ch === "*" && next === "/") {
      state.inBlockComment = false;
      return col + 1;
    }
    return col;
  }
  if (state.quote !== "") {
    state.collected += ch;
    if (ch === "\\" && col + 1 < line.length) {
      state.collected += line[col + 1] ?? "";
      return col + 1;
    }
    if (ch === state.quote) state.quote = "";
    return col;
  }
  return -1;
}

function stepUnquotedParamChar(ch, next, isPython, state) {
  if ((isPython && ch === "#") || (!isPython && ch === "/" && next === "/")) return "line-end";
  if (!isPython && ch === "/" && next === "*") {
    state.inBlockComment = true;
    return "block";
  }
  if (ch === "'" || ch === '"' || ch === "`") state.quote = ch;
  else if (ch === "(") state.depth += 1;
  else if (ch === ")") {
    state.depth -= 1;
    if (state.depth === 0) return "done";
  }
  state.collected += ch;
  return "continue";
}

function scanParamLine(line, startCol, isPython, state) {
  for (let col = startCol; col < line.length; col += 1) {
    const skipped = advanceIgnoredParamSpan(line, col, state);
    if (skipped >= 0) {
      col = skipped;
      continue;
    }
    const status = stepUnquotedParamChar(line[col] ?? "", line[col + 1] ?? "", isPython, state);
    if (status === "done") return true;
    if (status === "line-end") return false;
    if (status === "block") col += 1;
  }
  return false;
}

function collectBalancedParamList(lines, startLineIndex, afterOpenIndex, isPython) {
  const state = { depth: 1, quote: "", inBlockComment: false, collected: "" };
  const lastLine = Math.min(lines.length - 1, startLineIndex + 40);
  for (let lineIdx = startLineIndex; lineIdx <= lastLine; lineIdx += 1) {
    if (lineIdx > startLineIndex) state.collected += "\n";
    const startCol = lineIdx === startLineIndex ? afterOpenIndex : 0;
    if (scanParamLine(lines[lineIdx] ?? "", startCol, isPython, state)) {
      return { paramText: state.collected, endLineIndex: lineIdx };
    }
  }
  return null;
}

function selectFunctionPattern(normalizedPath) {
  if (/\.(?:[cm]?js|[cm]?ts)$/u.test(normalizedPath)) {
    return {
      isPy: false,
      pattern:
        /^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?function(?:[ \t]*\*[ \t]*|[ \t]+)([A-Za-z_$][A-Za-z0-9_$]*)(?:[ \t]*<[^>{}()]*>)?[ \t]*\(/u,
    };
  }
  if (/\.py$/u.test(normalizedPath)) {
    return {
      isPy: true,
      pattern: /^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/u,
    };
  }
  if (/\.go$/u.test(normalizedPath)) {
    return {
      isPy: false,
      pattern:
        /^[ \t]*func[ \t]+(?:\([^)]*\)[ \t]*)?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?[ \t]*\(/u,
    };
  }
  return null;
}

function scanFileFunctionParams(file, maxParams, findings) {
  const normalized = normalizePath(file.path);
  if (SKIP_SCAN_PATH_RE.test(normalized)) return;
  const target = selectFunctionPattern(normalized);
  if (!target) return;
  const lines = file.content.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const match = target.pattern.exec(lines[i] ?? "");
    if (!match) continue;
    const collected = collectBalancedParamList(lines, i, match[0].length, target.isPy);
    if (!collected) continue;
    const count = countParameters(collected.paramText, target.isPy);
    if (count > maxParams) {
      const fnName = match[1] ?? "anonymous";
      findings.push({
        rule: "max-params",
        file: normalized,
        line: i + 1,
        name: fnName,
        actual: count,
        limit: maxParams,
        message: `function "${fnName}" declares ${String(count)} parameters (max ${String(maxParams)})`,
      });
    }
    i = collected.endLineIndex;
  }
}

export function evaluateFunctionParams(files, maxParams = 5) {
  if (maxParams <= 0) return [];
  const findings = [];
  for (const file of files) scanFileFunctionParams(file, maxParams, findings);
  return findings;
}

export function evaluateDeepParentTraversals(files, mode = "error") {
  if (mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (
      SKIP_SCAN_PATH_RE.test(normalized) ||
      SKIP_SCAN_FILE_RE.test(normalized) ||
      !SOURCE_OR_CONFIG_EXT_RE.test(normalized)
    ) {
      continue;
    }
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      DEEP_PARENT_TRAVERSAL_RE.lastIndex = 0;
      for (const match of (lines[i] ?? "").matchAll(DEEP_PARENT_TRAVERSAL_RE)) {
        const depth = Math.floor(match[0].length / 3);
        findings.push({
          rule: "no-deep-parent-traversal",
          severity,
          file: normalized,
          line: i + 1,
          actual: depth,
          message: `cross-boundary parent traversal (${String(depth)} levels) detected; use package.json imports, marker lookup, or canonical URIs`,
        });
      }
    }
  }
  return findings;
}

const CANT_FAIL_PROFILES = {
  "js-ts": {
    fileRe: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/u,
    headerRe: /^\s*(?:test|it)(?:\.(?:skip|only|concurrent))?\s*\(\s*(['"`])(.+?)\1\s*,/u,
    assertionRe:
      /\b(?:assert[A-Za-z0-9_.]*|expect[A-Za-z0-9_.]*|should|verify[A-Za-z0-9_]*|t\.assert|t\.test|fail)\b|\bthrow\s+new\s+/u,
    mockOnlyRe:
      /\bexpect\([^)]+\)\s*(?:\.\s*not\s*)?\.\s*toHaveBeenCalled(?:Times|With|LastCalledWith|NthCalledWith)?\s*\(/u,
    trivialRes: [
      /\bassert\s*\.\s*ok\s*\(\s*true\s*(?:,|\))/u,
      /\bassert\s*\.\s*equal\s*\(\s*true\s*,\s*true\s*\)/u,
      /\bexpect\s*\(\s*(?:true|1)\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*(?:true|1)\s*\)/u,
      /\bexpect\s*\(\s*true\s*\)\s*\.\s*toBeTruthy\s*\(\s*\)/u,
    ],
  },
  python: {
    fileRe: /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/u,
    headerRe: /^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]*)\s*\(/u,
    assertionRe: /\b(?:assert|pytest\.raises|pytest\.fail|self\.assert[A-Za-z0-9_]*|self\.fail)\b/u,
    mockOnlyRe:
      /\.\s*assert_(?:called|called_once|called_with|called_once_with|any_call|has_calls|not_called)\s*\(/u,
    trivialRes: [
      /^\s*assert\s+(?:True|1)\s*(?:#.*)?$/u,
      /\bself\s*\.\s*assertTrue\s*\(\s*True\s*\)/u,
    ],
  },
  go: {
    fileRe: /(?:^|\/)[^/]+_test\.go$/u,
    headerRe: /^\s*func\s+(Test(?!Main\b)[A-Za-z0-9_]*)\s*\(/u,
    assertionRe:
      /\b(?:t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)|assert\.[A-Za-z0-9_]+|require\.[A-Za-z0-9_]+)\b/u,
    mockOnlyRe: /\.\s*AssertExpectations\s*\(/u,
    trivialRes: [
      /\bassert\s*\.\s*True\s*\(\s*t\s*,\s*true\s*\)/u,
      /\brequire\s*\.\s*True\s*\(\s*t\s*,\s*true\s*\)/u,
    ],
  },
};

const SHARED_SELF_COMPARE_RES = [
  /\bassert\s*\.\s*(?:deepStrictEqual|strictEqual|deepEqual|equal)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*,\s*\1\s*(?:,|\))/u,
  /\bexpect\s*\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*\1\s*\)/u,
  /^\s*assert\s+([A-Za-z_][A-Za-z0-9_.]*)\s*==\s*\1\s*(?:#.*)?$/u,
];

function hasExemption(lines, lineIdx) {
  return (
    EXEMPTION_RE.test(lines[lineIdx] ?? "") ||
    (lineIdx > 0 && EXEMPTION_RE.test(lines[lineIdx - 1] ?? ""))
  );
}

function makeConfigFinding({ severity, file, line, name, kind, message }) {
  return {
    rule: "cant-fail-test",
    severity,
    file,
    line,
    actual: 1,
    name,
    kind,
    language: "config",
    message,
  };
}

function inspectPlaywrightConfigLine({ file, severity, trimmed, lineNo, exempt, findings }) {
  const retry = /\bretries\s*:\s*(\d+)/u.exec(trimmed);
  if (retry && Number(retry[1]) > 0 && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.retries",
        kind: "flaky-passes-suite",
        message: `Playwright config enables retries (${retry[1]}), allowing flaky tests to pass silently`,
      }),
    );
  }
  const forbid = /\bforbidOnly\s*:\s*([^,\n}]+)/u.exec(trimmed);
  if (forbid && /^false\b/u.test(forbid[1].trim()) && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message: "Playwright config disables forbidOnly (`false`)",
      }),
    );
  }
  const flaky = /\bfailOnFlakyTests\s*:\s*([^,\n}]+)/u.exec(trimmed);
  if (flaky && /^false\b/u.test(flaky[1].trim()) && !exempt) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: lineNo,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message: "Playwright config sets failOnFlakyTests to false",
      }),
    );
  }
  return { sawForbidOnly: Boolean(forbid), sawFailOnFlaky: Boolean(flaky) };
}

function scanPlaywrightConfig(file, content, lines, severity) {
  const findings = [];
  let hasForbidOnly = false;
  let hasFailOnFlaky = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
    const seen = inspectPlaywrightConfigLine({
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
      makeConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.forbidOnly",
        kind: "only-not-forbidden",
        message: "Playwright config omits `forbidOnly: true` / CI guard",
      }),
    );
  }
  if (!hasFailOnFlaky && !EXEMPTION_RE.test(content)) {
    findings.push(
      makeConfigFinding({
        severity,
        file,
        line: 1,
        name: "playwright.failOnFlakyTests",
        kind: "flaky-passes-suite",
        message: "Playwright config omits `failOnFlakyTests: true`",
      }),
    );
  }
  return findings;
}

const RETRY_CONFIG_SPECS = [
  [
    VITEST_CFG_RE,
    /\bretry\s*:\s*(\d+)/u,
    "vitest.retry",
    "Vitest config enables `retry` retries, masking flaky failures",
  ],
  [
    JEST_CFG_RE,
    /\bretryTimes\s*\(\s*(\d+)/u,
    "jest.retryTimes",
    "Jest config enables `jest.retryTimes()`, masking flaky failures",
  ],
  [
    PYTEST_CFG_RE,
    /--reruns(?:=|\s+)(\d+)/u,
    "pytest.reruns",
    "Pytest configuration enables `--reruns`, masking flaky failures",
  ],
];

function scanRunnerConfig(file, content, severity) {
  const lines = content.split(/\r?\n/u);
  if (PLAYWRIGHT_CFG_RE.test(file)) return scanPlaywrightConfig(file, content, lines, severity);
  const spec = RETRY_CONFIG_SPECS.find(([re]) => re.test(file));
  if (!spec) return [];
  const [, pat, name, message] = spec;
  const findings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = pat.exec(lines[i] ?? "");
    if (m && Number(m[1]) > 0 && !hasExemption(lines, i)) {
      findings.push(
        makeConfigFinding({
          severity,
          file,
          line: i + 1,
          name,
          kind: "flaky-passes-suite",
          message,
        }),
      );
    }
  }
  return findings;
}

function collectJsHelperNames(lines, assertionRe) {
  const names = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/u.exec(lines[i] ?? "");
    if (!m) continue;
    const end = Math.min(lines.length, i + 60);
    if (assertionRe.test(lines.slice(i, end).join("\n"))) names.push(m[1]);
  }
  return names.length > 0 ? new RegExp(`\\b(?:${names.join("|")})\\s*\\(`, "u") : null;
}

function maskQuotesForBraces(line) {
  return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gu, (m) =>
    " ".repeat(m.length),
  );
}

function extractSimpleBraceBlock(lines, startIndex) {
  let depth = 0;
  let opened = false;
  const collected = [];
  const limit = Math.min(lines.length, startIndex + 240);
  for (let i = startIndex; i < limit; i += 1) {
    const line = lines[i] ?? "";
    collected.push(line);
    const masked = maskQuotesForBraces(line).replace(/\/\/.*$/u, "");
    for (const ch of masked) {
      if (ch === "{") {
        depth += 1;
        opened = true;
      } else if (ch === "}" && opened) {
        depth -= 1;
        if (depth === 0) return { lines: collected, endIndex: i };
      }
    }
  }
  return null;
}

function extractSimplePythonBlock(lines, startIndex, baseIndent) {
  let bodyStart = startIndex + 1;
  if (!/:\s*(?:#.*)?$/u.test(lines[startIndex] ?? "")) {
    while (bodyStart < lines.length && !/:\s*(?:#.*)?$/u.test(lines[bodyStart] ?? "")) {
      bodyStart += 1;
    }
    bodyStart += 1;
  }
  const collected = [];
  let i = bodyStart;
  for (; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      collected.push(line);
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= baseIndent) break;
    collected.push(line);
  }
  return { lines: collected, endIndex: Math.max(startIndex, i - 1) };
}

function evaluateTestBlock({
  file,
  severity,
  language,
  profile,
  helperRe,
  lineNo,
  name,
  bodyLines,
}) {
  const joined = bodyLines.join("\n");
  if (EXEMPTION_RE.test(joined)) return [];
  const findings = [];
  let totalAssertions = 0;
  let mockAssertions = 0;
  for (let idx = 0; idx < bodyLines.length; idx += 1) {
    const raw = bodyLines[idx] ?? "";
    if (profile.mockOnlyRe.test(raw)) {
      mockAssertions += 1;
      totalAssertions += 1;
    } else if (profile.assertionRe.test(raw) || helperRe?.test(raw)) {
      totalAssertions += 1;
    }
    if (
      SHARED_SELF_COMPARE_RES.some((re) => re.test(raw)) ||
      profile.trivialRes.some((re) => re.test(raw))
    ) {
      findings.push({
        rule: "cant-fail-test",
        severity,
        file,
        line: lineNo + idx,
        actual: 1,
        name,
        kind: "inert-assertion",
        language,
        message: `test "${name}" uses an inert constant or self-comparison assertion`,
      });
    }
  }
  if (totalAssertions === 0) {
    findings.push({
      rule: "cant-fail-test",
      severity,
      file,
      line: lineNo,
      actual: 1,
      name,
      kind: "zero-assertion",
      language,
      message: `test "${name}" contains zero assertions`,
    });
  } else if (mockAssertions > 0 && mockAssertions === totalAssertions) {
    findings.push({
      rule: "cant-fail-test",
      severity,
      file,
      line: lineNo,
      actual: 1,
      name,
      kind: "mock-only-oracle",
      language,
      message: `test "${name}" asserts only mock call expectations without verifying behavior`,
    });
  }
  return findings;
}

function scanJsCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES["js-ts"];
  const helperRe = collectJsHelperNames(lines, profile.assertionRe);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      !EXEMPTION_RE.test(line) &&
      /\b(?:it|test|describe)\.only\s*\(|\bf(?:it|describe)\s*\(/u.test(line)
    ) {
      findings.push({
        rule: "cant-fail-test",
        severity,
        file: normalized,
        line: i + 1,
        actual: 1,
        name: "focused-test",
        kind: "only-not-forbidden",
        language: "js-ts",
        message: "focused test modifier (`.only` / `fit` / `fdescribe`) committed in suite",
      });
    }
    const m = profile.headerRe.exec(line);
    if (!m) continue;
    const block = extractSimpleBraceBlock(lines, i);
    if (!block) continue;
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "js-ts",
        profile,
        helperRe,
        lineNo: i + 1,
        name: m[2] ?? "anonymous",
        bodyLines: block.lines,
      }),
    );
  }
}

function scanPythonCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES.python;
  for (let i = 0; i < lines.length; i += 1) {
    const m = profile.headerRe.exec(lines[i] ?? "");
    if (!m) continue;
    const block = extractSimplePythonBlock(lines, i, (m[1] ?? "").length);
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "python",
        profile,
        helperRe: null,
        lineNo: i + 1,
        name: m[2] ?? "test",
        bodyLines: block.lines,
      }),
    );
    i = block.endIndex;
  }
}

function scanGoCantFailFile(normalized, lines, severity, findings) {
  const profile = CANT_FAIL_PROFILES.go;
  for (let i = 0; i < lines.length; i += 1) {
    const m = profile.headerRe.exec(lines[i] ?? "");
    if (!m) continue;
    const block = extractSimpleBraceBlock(lines, i);
    if (!block) continue;
    findings.push(
      ...evaluateTestBlock({
        file: normalized,
        severity,
        language: "go",
        profile,
        helperRe: null,
        lineNo: i + 1,
        name: m[1] ?? "Test",
        bodyLines: block.lines,
      }),
    );
  }
}

export function evaluateCantFailTests(files, mode = "error") {
  if (mode === "off") return [];
  const severity = mode === "warn" ? "warning" : "error";
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (SKIP_SCAN_PATH_RE.test(normalized)) continue;
    const cfgHits = scanRunnerConfig(normalized, file.content, severity);
    if (cfgHits.length > 0) {
      findings.push(...cfgHits);
      continue;
    }
    const lines = file.content.split(/\r?\n/u);
    if (CANT_FAIL_PROFILES["js-ts"].fileRe.test(normalized)) {
      scanJsCantFailFile(normalized, lines, severity, findings);
    } else if (CANT_FAIL_PROFILES.python.fileRe.test(normalized)) {
      scanPythonCantFailFile(normalized, lines, severity, findings);
    } else if (CANT_FAIL_PROFILES.go.fileRe.test(normalized)) {
      scanGoCantFailFile(normalized, lines, severity, findings);
    }
  }
  return findings;
}

function formatSurvivingMutantRecord(norm, record) {
  const prefix = record.mutator ? `[${record.mutator}] ` : "";
  return {
    rule: "diff-surviving-mutants",
    severity: "warning",
    file: norm,
    ...(typeof record.line === "number" ? { line: record.line } : {}),
    survivedCount: 1,
    message: `surviving diff mutant: ${prefix}${record.description ?? "mutant escaped changed-file tests"}`,
  };
}

function collectMutantRecords(mutants, changedSet) {
  let detected = 0;
  let survived = 0;
  const scopedFiles = new Set();
  const findings = [];
  for (const record of mutants) {
    const norm = normalizePath(record.file);
    if (changedSet !== null && !changedSet.has(norm)) continue;
    scopedFiles.add(norm);
    const status = String(record.status ?? "")
      .trim()
      .toLowerCase();
    if (status === "killed" || status === "timeout") {
      detected += 1;
    } else if (status === "survived" || status === "nocoverage") {
      survived += 1;
      findings.push(formatSurvivingMutantRecord(norm, record));
    }
  }
  return { detected, survived, scopedFiles: [...scopedFiles], findings };
}

export function evaluateDiffMutationReport({ mutationReport, changedFiles } = {}) {
  if (!mutationReport) {
    return { status: "skip", detected: 0, survived: 0, total: 0, scopedFiles: [], findings: [] };
  }
  const changedSet =
    changedFiles && changedFiles.length > 0 ? new Set(changedFiles.map(normalizePath)) : null;
  let summary;
  if (Array.isArray(mutationReport.mutants) && mutationReport.mutants.length > 0) {
    summary = collectMutantRecords(mutationReport.mutants, changedSet);
  } else {
    const detected = (mutationReport.killed ?? 0) + (mutationReport.timeout ?? 0);
    const survived = (mutationReport.survived ?? 0) + (mutationReport.noCoverage ?? 0);
    const findings =
      survived > 0
        ? [
            {
              rule: "diff-surviving-mutants",
              severity: "warning",
              file: "mutation-report",
              survivedCount: survived,
              message: `${String(survived)} surviving mutant(s) in changed file`,
            },
          ]
        : [];
    summary = { detected, survived, scopedFiles: [], findings };
  }
  const total = summary.detected + summary.survived;
  if (total === 0) {
    return { status: "skip", detected: 0, survived: 0, total: 0, scopedFiles: [], findings: [] };
  }
  return {
    status: summary.findings.length === 0 ? "clean" : "reported",
    ...summary,
    total,
  };
}
