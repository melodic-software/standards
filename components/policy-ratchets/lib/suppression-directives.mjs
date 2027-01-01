export const WHOLE_FILE = "the whole file";

export const GENERATED_HEADER = "generated-code header";

export function isSwitchedOff(value) {
  return typeof value === "boolean" && !value;
}

export const REASON_HOMES = Object.freeze({
  anywhere: "on the same line or in the comment directly above it",
  ownComment: "in the comment directly above it",
  nextComment: "in a second comment on the same line or in the comment directly above it",
  above: "in the comment directly above it, not on the same line",
  aloneBelow:
    "in the comment directly above it, with no other words in the directive, because the tool reads them as part of it",
});

const PROGRAM_KINDS = [
  "js",
  "css",
  "python",
  "shell",
  "csharp",
  "go",
  "java",
  "ruby",
  "powershell",
  "lua",
  "gdscript",
  "sql",
  "wgsl",
];
const INFRASTRUCTURE_KINDS = ["yaml", "hcl", "dockerfile"];
const ANALYZED_KINDS = [...PROGRAM_KINDS, ...INFRASTRUCTURE_KINDS, "html"];
const ALL_KINDS = [...ANALYZED_KINDS, "toml", "markdown"];
const COMMA_LIST = String.raw`[\w./-]+(?:\s*,\s*[\w./-]+)*`;
const BRACKET_LIST = String.raw`\s*\[(?<rules>[^\]]*)\]`;
const EQUALS_LIST = String.raw`\s*=\s*(?<rules>${COMMA_LIST})`;
const COLON_LIST = String.raw`\s*:\s*(?<rules>${COMMA_LIST})`;
const EXPIRING_LIST = `${COLON_LIST}(?::exp:[0-9-]+)?`;
const NO_LIST = "(?!)";
const NOQA = "[Nn][Oo][Qq][Aa]";
const NOQA_LIST = String.raw`\s*:\s*(?<rules>[A-Z]+[0-9]+(?:[\s,]+[A-Z]+[0-9]+)*)`;
const SHELLCHECK_WORD = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])*`;
const SHELLCHECK_VALUE = `(?:${COMMA_LIST}|${SHELLCHECK_WORD})`;
const SHELLCHECK_DISABLE_RE = new RegExp(String.raw`\sdisable\s*=\s*["']?(${COMMA_LIST})`, "gu");

const PYRIGHT_LOWER_MODE = "(?:basic|standard)";
const PYRIGHT_RULE_OFF = String.raw`report\w+\s*=\s*(?:false|none)`;
const PYRIGHT_SETTING = String.raw`\s*(?:${PYRIGHT_LOWER_MODE}|${PYRIGHT_RULE_OFF})\s*(?:,|$)`;
const PYRIGHT_SETTING_RE = new RegExp(`^${PYRIGHT_SETTING}`, "u");

const splitRules = (text = "") =>
  text
    .split(/[\s,]+/u)
    .map((rule) => rule.replace(/^rule:/u, ""))
    .filter(Boolean);

export const readShellcheckRules = (text = "") =>
  [...text.matchAll(SHELLCHECK_DISABLE_RE)].flatMap(([, list]) => splitRules(list));

const readPyrightSettings = (text) =>
  text
    .split(",")
    .filter((setting) => PYRIGHT_SETTING_RE.test(setting))
    .map((setting) => setting.split("=", 1)[0].trim());

const directive = (tool, kinds, marker, options = {}) => ({
  tool,
  kinds: new Set(kinds),
  pattern: new RegExp(
    String.raw`^(?:${marker})(?![\w-])(?:${options.rules ?? NO_LIST})?`,
    options.flags ?? "u",
  ),
  canNameRule: options.rules !== undefined,
  allowsLead: true,
  reasonHome: "above",
  needsLink: false,
  readRules: splitRules,
  isWholeFileAtTop: false,
  isReadOnlyAtTop: false,
  wholeFile: /(?!)/u,
  ...options,
});

export const DIRECTIVES = [
  directive("eslint", ["js", "css", "html"], "eslint-disable(?:-next-line|-line)?", {
    rules: String.raw`\s+(?<rules>(?!--)[^\s,]+(?:\s*,\s*[^\s,]+)*)(?=\s+--|\s*$)`,
    wholeFile: /disable(?!-)/u,
    reasonHome: "ownComment",
  }),
  directive("typescript", ["js"], "@ts-(?:ignore|expect-error|nocheck)", {
    wholeFile: /nocheck/u,
    reasonHome: "anywhere",
  }),
  directive("biome", ["js", "css", "html"], "biome-ignore(?:-all|-start)?", {
    rules: String.raw`\s+(?<rules>[\w/-]+(?:\([^)]*\))?(?:\s+[\w/-]+(?:\([^)]*\))?)*)(?=\s*:)`,
    wholeFile: /^biome-ignore-/u,
    reasonHome: "anywhere",
  }),
  directive("istanbul", ["js"], String.raw`istanbul\s+ignore\s+(?:if|else|next|file)`, {
    wholeFile: /file$/u,
    reasonHome: "anywhere",
  }),
  directive("c8", ["js"], String.raw`c8\s+ignore\s+(?:next|start)`, { wholeFile: /start$/u }),
  directive("stryker", ["js"], String.raw`Stryker\s+disable(?:\s+next-line)?`, {
    rules: String.raw`\s+(?<rules>\w+(?:\s*,\s*\w+)*)`,
    wholeFile: /disable(?!\s+next-line)/u,
    reasonHome: "ownComment",
  }),
  directive("noqa", ["python"], String.raw`(?:ruff|flake8)\s*:\s*${NOQA}`, {
    rules: NOQA_LIST,
    wholeFile: /^/u,
    reasonHome: "anywhere",
  }),
  directive("noqa", ["python"], String.raw`ruff\s*:\s*(?:file-ignore|ignore|disable)`, {
    rules: BRACKET_LIST,
    wholeFile: /file-ignore|disable/u,
    reasonHome: "anywhere",
  }),
  directive("noqa", ["python"], NOQA, { rules: NOQA_LIST, reasonHome: "anywhere" }),
  directive("complexipy", ["python"], String.raw`complexipy\s*:\s*ignore`, {
    flags: "iu",
    reasonHome: "anywhere",
  }),
  directive("type: ignore", ["python"], String.raw`type\s*:\s*ignore`, {
    rules: BRACKET_LIST,
    isWholeFileAtTop: true,
    reasonHome: "nextComment",
  }),
  directive("mypy", ["python"], String.raw`mypy\s*:\s*ignore-errors`, {
    rules: NO_LIST,
    wholeFile: /^/u,
  }),
  directive("mypy", ["python"], String.raw`mypy\s*:\s*disable-error-code`, {
    rules: String.raw`\s*=\s*"?(?<rules>${COMMA_LIST})`,
    wholeFile: /^/u,
  }),
  directive("ty", ["python"], String.raw`ty\s*:\s*ignore`, {
    rules: BRACKET_LIST,
    isWholeFileAtTop: true,
    reasonHome: "nextComment",
  }),
  directive("pyright", ["python"], String.raw`pyright\s*:\s*ignore`, {
    rules: BRACKET_LIST,
    reasonHome: "nextComment",
  }),
  directive("pyright", ["python"], String.raw`pyright(?=\s*:(?:[^,]*,)*${PYRIGHT_SETTING})`, {
    rules: String.raw`\s*:(?<rules>.*)`,
    readRules: readPyrightSettings,
    wholeFile: /^/u,
    needsLink: true,
  }),
  directive("pylint", ["python"], String.raw`pylint\s*:\s*(?:disable(?:-next|-line)?|skip-file)`, {
    rules: EQUALS_LIST,
    wholeFile: /skip-file/u,
    isWholeFileAtTop: true,
  }),
  directive(
    "coverage.py",
    ["python"],
    String.raw`(?:pragma|PRAGMA)[:\s]?\s*(?:no|NO)\s*(?:cover|COVER|branch|BRANCH)`,
    { reasonHome: "anywhere" },
  ),
  directive("bandit", ["python"], "nosec", {
    rules: String.raw`:?\s*(?<rules>B[0-9]+(?:\s*,\s*B[0-9]+)*)`,
  }),
  directive("gosec", ["go"], "nosec", {
    rules: String.raw`\s*(?<rules>G[0-9]+(?:[\s,]+G[0-9]+)*)`,
    reasonHome: "ownComment",
  }),
  directive(
    "shellcheck",
    ["shell"],
    String.raw`shellcheck(?=(?:\s+[\w-]+=${SHELLCHECK_WORD})*?\s+disable\s*=)`,
    {
      rules: String.raw`(?<rules>(?:\s+[\w-]+\s*=\s*${SHELLCHECK_VALUE})+)`,
      readRules: readShellcheckRules,
      isWholeFileAtTop: true,
      reasonHome: "nextComment",
    },
  ),
  directive("golangci-lint", ["go"], "nolint", {
    rules: String.raw`:(?<rules>[\w-]+(?:,[\w-]+)*)`,
    allowsLead: false,
    isWholeFileAtTop: true,
    reasonHome: "nextComment",
  }),
  directive("gocognit", ["go"], "gocognit:ignore", { allowsLead: false }),
  directive(GENERATED_HEADER, ["go"], String.raw`(?://)? Code generated .* DO NOT EDIT\.$`, {
    allowsLead: false,
    isReadOnlyAtTop: true,
    wholeFile: /^/u,
  }),
  directive("selene", ["lua"], String.raw`\s*#?\s*selene\s*:\s*allow`, {
    rules: String.raw`\s*\((?<rules>[^)]*)\)`,
    allowsLead: false,
    wholeFile: /^\s*#/u,
  }),
  directive("stylua", ["lua"], String.raw`\s*stylua: ignore(?: start)?(?=\s*$)`, {
    allowsLead: false,
    wholeFile: /start$/u,
    reasonHome: "aloneBelow",
  }),
  directive("gdlint", ["gdscript"], String.raw`gdlint(?:\s*:\s*(?:ignore|disable)|-ignore)`, {
    rules: String.raw`\s*(?:=|:)\s*(?<rules>${COMMA_LIST})`,
    wholeFile: /disable/u,
  }),
  directive("gdformat", ["gdscript"], String.raw`(?:gdformat|fmt)\s*:\s*off`, {
    wholeFile: /off$/u,
    reasonHome: "aloneBelow",
  }),
  directive("sqruff", ["sql"], String.raw`${NOQA}\s*:\s*disable`, {
    rules: EQUALS_LIST,
    flags: "iu",
    wholeFile: /^/u,
  }),
  directive("sqruff", ["sql"], String.raw`${NOQA}(?!\s*:\s*enable\b)`, {
    rules: String.raw`\s*:\s*(?<rules>[A-Za-z]+[0-9]+(?:[\s,]+[A-Za-z]+[0-9]+)*)`,
    flags: "iu",
    reasonHome: "anywhere",
  }),
  directive("markdownlint", ["markdown"], "markdownlint-disable(?:-line|-next-line|-file)?", {
    rules: String.raw`\s+(?<rules>(?!--)[\w-]+(?![\w:-])(?:\s+(?!--)[\w-]+(?![\w:-]))*)`,
    flags: "iu",
    wholeFile: /disable(?!-(?:next-)?line)/iu,
    reasonHome: "aloneBelow",
  }),
  directive("rubocop", ["ruby"], String.raw`rubocop\s*:\s*(?:disable|todo)`, {
    rules: String.raw`\s+(?<rules>${COMMA_LIST})`,
    reasonHome: "ownComment",
  }),
  directive("yamllint", ["yaml"], String.raw`yamllint\s+disable(?:-line|-file)?`, {
    rules: String.raw`(?<rules>(?:\s+rule:[\w-]+)+)`,
    wholeFile: /disable(?!-line)/u,
    reasonHome: "aloneBelow",
  }),
  directive("zizmor", ["yaml"], String.raw`zizmor\s*:\s*ignore`, {
    rules: BRACKET_LIST,
    reasonHome: "anywhere",
  }),
  directive("hadolint", ["dockerfile"], String.raw`hadolint\s+(?:global\s+)?ignore`, {
    rules: EQUALS_LIST,
    wholeFile: /global/u,
  }),
  directive("checkov", INFRASTRUCTURE_KINDS, String.raw`checkov\s*:\s*skip`, {
    rules: EQUALS_LIST,
    reasonHome: "ownComment",
  }),
  directive("trivy", INFRASTRUCTURE_KINDS, String.raw`trivy\s*:\s*ignore`, {
    rules: EXPIRING_LIST,
  }),
  directive("tfsec", ["hcl", "yaml"], String.raw`tfsec\s*:\s*ignore`, { rules: EXPIRING_LIST }),
  directive("semgrep", ANALYZED_KINDS, "nosemgrep", { rules: COLON_LIST }),
  directive("ast-grep", ANALYZED_KINDS, "ast-grep-ignore", {
    rules: COLON_LIST,
    reasonHome: "anywhere",
  }),
  directive("typos", ALL_KINDS, "spellchecker:(?:off|disable-line|ignore-next-line)", {
    wholeFile: /off$/u,
    reasonHome: "aloneBelow",
  }),
  directive(
    "editorconfig-checker",
    ALL_KINDS,
    "editorconfig-checker-disable(?:-line|-next-line|-file)?",
    { wholeFile: /disable(?!-(?:next-)?line)/u, reasonHome: "anywhere" },
  ),
];

const EVERY_RULE_RE = /^(?:all|(?:SC)?\d+-(?:SC)?\d+|(?:lint|assist)(?:\/\w+)?)$/iu;

export function nameOneRule(rule) {
  return EVERY_RULE_RE.test(rule) ? "" : rule;
}
