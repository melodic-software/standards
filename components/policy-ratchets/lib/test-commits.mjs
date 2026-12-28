import { posix } from "node:path";

import { normalizePath } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { TEST_FILE_PATTERNS } from "./test-files.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

export const HERMETIC_TEST_COMMIT_RULE = "hermetic-test-commit";

const SCAFFOLD_FILE_NAME = "scaffold.sh";
const DOTTED_TEST_FILE_RE = /\.test\.[^/]+$/u;
const SHELL_FILE_RE = /\.(?:sh|bash|bats|zsh)$/u;
const GO_TEST_FILE_RE = TEST_FILE_PATTERNS.go;
const SHELL_GIT_GLOBAL_OPTIONS_THEN_COMMIT_RE =
  /(?:^|[\s;&|(`])git(?:\s+(?:-[cC]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+commit(?![\w.-])/u;
// Why: in code a "git commit" string is data, so only a quoted commit argument is a call.
const CODE_GIT_LINE_RE = /git/iu;
const CODE_COMMIT_ARGUMENT_RE = /["'`]commit["'`]/u;
const SIGNING_OFF_OR_ISOLATED_CONFIG_RES = Object.freeze([
  /commit\.gpgsign["'\s,=:]*false/iu,
  /--no-gpg-sign\b/u,
  /\bGIT_CONFIG_GLOBAL\b/u,
]);
const JS_RELATIVE_SPECIFIER_RE =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])(\.{1,2}\/[^"'\n]+)\1/gu;
const SHELLCHECK_SOURCE_RE = /#\s*shellcheck\s+source=(\S+)/gu;
const JS_TO_TS_EXTENSION_RE = /\.([cm]?)js$/u;

export function isTestCommitScanPath(filePath) {
  return (
    GO_TEST_FILE_RE.test(filePath) ||
    DOTTED_TEST_FILE_RE.test(filePath) ||
    posix.basename(filePath) === SCAFFOLD_FILE_NAME
  );
}

function isCommitLine(line, isShell) {
  return isShell
    ? SHELL_GIT_GLOBAL_OPTIONS_THEN_COMMIT_RE.test(line)
    : CODE_GIT_LINE_RE.test(line) && CODE_COMMIT_ARGUMENT_RE.test(line);
}

function referencedPaths(filePath, content, contentByPath) {
  const dir = posix.dirname(filePath);
  const jsPaths = [...content.matchAll(JS_RELATIVE_SPECIFIER_RE)].flatMap(([, , specifier]) => {
    const joined = posix.join(dir, specifier);
    return [joined, joined.replace(JS_TO_TS_EXTENSION_RE, ".$1ts")];
  });
  // Why: ShellCheck resolves source= from the working directory, yet scripts here also
  // write it relative to themselves.
  const shellPaths = [...content.matchAll(SHELLCHECK_SOURCE_RE)].flatMap(([, specifier]) => [
    posix.join(dir, specifier),
    posix.normalize(specifier),
  ]);
  const resolved = [...jsPaths, ...shellPaths];
  // Why: Go test files of one package share helpers without importing them.
  const goSiblings = GO_TEST_FILE_RE.test(filePath)
    ? [...contentByPath.keys()].filter(
        (path) => GO_TEST_FILE_RE.test(path) && posix.dirname(path) === dir,
      )
    : [];
  return [...resolved, ...goSiblings].filter((path) => contentByPath.has(path));
}

function createHermeticReader(repositoryFiles) {
  const contentByPath = new Map(
    repositoryFiles.map(({ path, content }) => [normalizePath(path), content]),
  );
  const memo = new Map();
  // Invariant: a path still being visited reads as not hermetic, which ends import cycles.
  function isHermetic(filePath, content) {
    if (memo.has(filePath)) return memo.get(filePath);
    memo.set(filePath, false);
    const hermetic =
      SIGNING_OFF_OR_ISOLATED_CONFIG_RES.some((marker) => marker.test(content)) ||
      referencedPaths(filePath, content, contentByPath).some((path) =>
        isHermetic(path, contentByPath.get(path)),
      );
    memo.set(filePath, hermetic);
    return hermetic;
  }
  return isHermetic;
}

/**
 * Flags each `git commit` in a test file or probe scaffold whose file, and the helpers it
 * imports or sources, neither turn commit signing off nor isolate the global git config:
 * such a test fails on every machine whose user signs commits.
 */
export function evaluateHermeticTestCommits(
  files,
  mode = DEFAULT_RATCHETS.hermeticTestCommits,
  repositoryFiles = files,
) {
  if (mode === "off") return Object.freeze([]);
  const severity = resolveSeverity(mode);
  const isHermetic = createHermeticReader(repositoryFiles);
  const findings = [];
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!isTestCommitScanPath(normalized) || isHermetic(normalized, file.content)) continue;
    const isShell = SHELL_FILE_RE.test(normalized);
    const lines = file.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      if (!isCommitLine(lines[i] ?? "", isShell)) continue;
      findings.push(
        Object.freeze({
          rule: HERMETIC_TEST_COMMIT_RULE,
          severity,
          file: normalized,
          line: i + 1,
          message:
            "git commit in a test that neither turns off commit signing nor isolates the global git config. Fix: pass `-c commit.gpgsign=false` (or `--no-gpg-sign`) to the commit, or set GIT_CONFIG_GLOBAL to an empty file in the test or a helper it imports. Not a fix: relying on the machine's global git config.",
        }),
      );
    }
  }
  return Object.freeze(findings);
}
