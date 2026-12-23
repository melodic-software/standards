import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";

const KIND_BY_EXTENSION = new Map(
  Object.entries({
    js: "js jsx mjs cjs ts tsx mts cts vue svelte css scss json jsonc",
    python: "py pyi",
    shell: "sh bash ksh bats",
    csharp: "cs",
    go: "go",
    powershell: "ps1 psm1 psd1",
    markdown: "md markdown",
    ruby: "rb rake gemspec",
    java: "java",
    lua: "lua",
    yaml: "yml yaml",
    toml: "toml",
    hcl: "tf tfvars hcl",
    dockerfile: "dockerfile",
  }).flatMap(([kind, extensions]) => extensions.split(" ").map((extension) => [extension, kind])),
);
const KIND_BY_NAME = new Map([
  ["Gemfile", "ruby"],
  ["Rakefile", "ruby"],
  ["Dockerfile", "dockerfile"],
]);
const KIND_BY_SHEBANG = [
  [/\b(?:bash|ksh|sh)\b/u, "shell"],
  [/\bpython[0-9.]*\b/u, "python"],
  [/\bpwsh\b/u, "powershell"],
  [/\bruby\b/u, "ruby"],
  [/\bnode\b/u, "js"],
];

const PROGRAM_KINDS = [
  "js",
  "python",
  "shell",
  "csharp",
  "go",
  "java",
  "ruby",
  "powershell",
  "lua",
];
const INFRASTRUCTURE_KINDS = ["yaml", "hcl", "dockerfile"];
const ANALYZED_KINDS = [...PROGRAM_KINDS, ...INFRASTRUCTURE_KINDS];
const ALL_KINDS = [...ANALYZED_KINDS, "toml", "markdown"];
const COMMA_LIST = String.raw`[\w./-]+(?:\s*,\s*[\w./-]+)*`;
const BRACKET_LIST = String.raw`\s*\[(?<rules>[^\]]*)\]`;

const directive = (tool, kinds, marker, ruleList) => ({
  tool,
  kinds: new Set(kinds),
  pattern: new RegExp(String.raw`^(?:${marker})(?![\w-])(?:${ruleList ?? "(?!)"})?`, "u"),
  canNameRule: ruleList !== undefined,
  allowsLead: true,
});

const DIRECTIVES = [
  directive(
    "eslint",
    ["js"],
    "eslint-disable(?:-next-line|-line)?",
    String.raw`\s+(?<rules>(?!--)[^\s,]+(?:\s*,\s*[^\s,]+)*)(?=\s+--|\s*$)`,
  ),
  directive("typescript", ["js"], "@ts-(?:ignore|expect-error|nocheck)"),
  directive(
    "biome",
    ["js"],
    "biome-ignore(?:-all|-start)?",
    String.raw`\s+(?<rules>[\w/-]+(?:\([^)]*\))?(?:\s+[\w/-]+(?:\([^)]*\))?)*)(?=\s*:)`,
  ),
  directive("istanbul", ["js"], String.raw`istanbul\s+ignore\s+(?:if|else|next|file)`),
  directive("c8", ["js"], String.raw`c8\s+ignore\s+(?:next|start)`),
  directive(
    "stryker",
    ["js"],
    String.raw`Stryker\s+disable(?:\s+next-line)?`,
    String.raw`\s+(?<rules>\w+(?:\s*,\s*\w+)*)`,
  ),
  directive(
    "ruff file",
    ["python"],
    String.raw`ruff\s*:\s*noqa`,
    String.raw`\s*:\s*(?<rules>[A-Z]+[0-9]+(?:\s*,\s*[A-Z]+[0-9]+)*)`,
  ),
  directive(
    "noqa",
    ["python"],
    "noqa",
    String.raw`\s*:\s*(?<rules>[A-Z]+[0-9]+(?:[\s,]+[A-Z]+[0-9]+)*)`,
  ),
  directive("type: ignore", ["python"], String.raw`type\s*:\s*ignore`, BRACKET_LIST),
  directive("ty", ["python"], String.raw`ty\s*:\s*ignore`, BRACKET_LIST),
  directive("pyright", ["python"], String.raw`pyright\s*:\s*ignore`, BRACKET_LIST),
  directive(
    "pylint",
    ["python"],
    String.raw`pylint\s*:\s*disable(?:-next|-line)?`,
    String.raw`\s*=\s*(?<rules>${COMMA_LIST})`,
  ),
  directive(
    "coverage.py",
    ["python"],
    String.raw`(?:pragma|PRAGMA)[:\s]?\s*(?:no|NO)\s*(?:cover|COVER|branch|BRANCH)`,
  ),
  directive("bandit", ["python"], "nosec", String.raw`:?\s*(?<rules>B[0-9]+(?:\s*,\s*B[0-9]+)*)`),
  directive("gosec", ["go"], "nosec", String.raw`\s*(?<rules>G[0-9]+(?:[\s,]+G[0-9]+)*)`),
  directive(
    "shellcheck",
    ["shell"],
    String.raw`shellcheck\s+disable`,
    String.raw`\s*=\s*(?<rules>${COMMA_LIST})`,
  ),
  {
    ...directive("golangci-lint", ["go"], "nolint", String.raw`:(?<rules>[\w-]+(?:,[\w-]+)*)`),
    allowsLead: false,
  },
  directive("selene", ["lua"], String.raw`selene\s*:\s*allow`, String.raw`\s*\((?<rules>[^)]*)\)`),
  directive(
    "markdownlint",
    ["markdown"],
    "markdownlint-disable(?:-line|-next-line|-file)?",
    String.raw`\s+(?<rules>[\w-]+(?![\w:-])(?:\s+(?!--)[\w-]+(?![\w:-]))*)`,
  ),
  directive(
    "rubocop",
    ["ruby"],
    String.raw`rubocop\s*:\s*(?:disable|todo)`,
    String.raw`\s+(?<rules>${COMMA_LIST})`,
  ),
  directive(
    "yamllint",
    ["yaml"],
    String.raw`yamllint\s+disable(?:-line|-file)?`,
    String.raw`(?<rules>(?:\s+rule:[\w-]+)+)`,
  ),
  directive("zizmor", ["yaml"], String.raw`zizmor\s*:\s*ignore`, BRACKET_LIST),
  directive(
    "hadolint",
    ["dockerfile"],
    String.raw`hadolint\s+(?:global\s+)?ignore`,
    String.raw`\s*=\s*(?<rules>${COMMA_LIST})`,
  ),
  directive(
    "checkov",
    INFRASTRUCTURE_KINDS,
    String.raw`checkov\s*:\s*skip`,
    String.raw`\s*=\s*(?<rules>${COMMA_LIST})`,
  ),
  directive(
    "trivy",
    INFRASTRUCTURE_KINDS,
    String.raw`trivy\s*:\s*ignore`,
    String.raw`\s*:\s*(?<rules>${COMMA_LIST})(?::exp:[0-9-]+)?`,
  ),
  directive(
    "tfsec",
    ["hcl", "yaml"],
    String.raw`tfsec\s*:\s*ignore`,
    String.raw`\s*:\s*(?<rules>${COMMA_LIST})(?::exp:[0-9-]+)?`,
  ),
  directive("semgrep", ANALYZED_KINDS, "nosemgrep", String.raw`\s*:\s*(?<rules>${COMMA_LIST})`),
  directive(
    "ast-grep",
    ANALYZED_KINDS,
    "ast-grep-ignore",
    String.raw`\s*:\s*(?<rules>${COMMA_LIST})`,
  ),
  directive("typos", ALL_KINDS, "spellchecker:(?:off|disable-line|ignore-next-line)"),
  directive(
    "editorconfig-checker",
    ALL_KINDS,
    "editorconfig-checker-disable(?:-line|-next-line|-file)?",
  ),
];
const GITLEAKS_ALLOW = {
  tool: "gitleaks",
  pattern: /gitleaks:allow/u,
  canNameRule: false,
  allowsLead: false,
};

const COMMENT_LEAD_RE = /^[\s*#]+/u;
const CSHARP_PRAGMA_RE = /^\s*#\s*pragma\s+warning\s+disable\b(?<rules>.*)$/u;
const STRING_RE = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/gu;
const JUSTIFICATION_RE = /\bJustification\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/iu;
const MAX_ATTRIBUTE_LINES = 10;
const ruleIdOf = (text = "") => text.split(":", 1)[0].trim();
const ATTRIBUTES = {
  csharp: {
    tool: "SuppressMessage",
    pattern: /\b(?:Unconditional)?SuppressMessage(?:Attribute)?\s*\(/u,
    readRules: (strings) => [ruleIdOf(strings[1])],
  },
  powershell: {
    tool: "PSScriptAnalyzer",
    pattern: /\bSuppressMessage(?:Attribute)?\s*\(/iu,
    readRules: (strings) => [ruleIdOf(strings[0])],
  },
  java: {
    tool: "SuppressWarnings",
    pattern: /@(?:java\.lang\.)?SuppressWarnings\s*\(/u,
    readRules: (strings) => strings,
  },
};
const ANY_SUPPRESSION_RE =
  /disable|ignore|@ts-|noqa|pragma|nosec|nosemgrep|nolint|suppress|selene|skip|gitleaks:allow|spellchecker:off|rubocop/iu;

export const SUPPRESSION_CATEGORIES = Object.freeze({
  "outside-limit": "a tool or owner outside this file forces it",
  "false-positive": "the rule matches text that is not its target",
  "owner-keep": "a linked owner decision keeps it",
});
const REASON_RE = new RegExp(
  String.raw`(?<![\w-])(?:${Object.keys(SUPPRESSION_CATEGORIES).join("|")}):[ \t]*[^\n]*?\p{L}{2}`,
  "u",
);

export function hasCategoryAndReason(text) {
  return REASON_RE.test(text);
}

function kindOf(filePath, content) {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  if (KIND_BY_NAME.has(name)) return KIND_BY_NAME.get(name);
  if (name.startsWith("Dockerfile.")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  if (dot > 0) return KIND_BY_EXTENSION.get(name.slice(dot + 1).toLowerCase());
  const [shebang] = /^#![^\r\n]*/u.exec(content) ?? [];
  return shebang && KIND_BY_SHEBANG.find(([pattern]) => pattern.test(shebang))?.[1];
}

function splitRules(text = "") {
  const rules = text
    .split(/[\s,]+/u)
    .map((rule) => rule.replace(/^rule:/u, ""))
    .filter(Boolean);
  return rules.length > 0 ? rules : [""];
}

function suppressionsIn({ tool, canNameRule, rules, explanation }) {
  return rules.map((rule) => ({
    tool,
    rule,
    isExplained: (rule !== "" || !canNameRule) && hasCategoryAndReason(explanation),
    mustNameRule: rule === "" && canNameRule,
  }));
}

function matchDirective(comment, { pattern, allowsLead }) {
  return pattern.exec(allowsLead ? comment.replace(COMMENT_LEAD_RE, "") : comment);
}

function readDirectives(comments, directives) {
  return comments.flatMap((comment, index) => {
    const heading = directives.find((candidate) => matchDirective(comment, candidate));
    return [heading, GITLEAKS_ALLOW].flatMap((candidate) => {
      const match = candidate && matchDirective(comment, candidate);
      if (!match) return [];
      const { input } = match;
      const rest = `${input.slice(0, match.index)}\n${input.slice(match.index + match[0].length)}`;
      return [
        {
          tool: candidate.tool,
          canNameRule: candidate.canNameRule,
          rules: splitRules(match.groups?.rules),
          explanation: comments.with(index, rest).join("\n"),
        },
      ];
    });
  });
}

function readAttributeText(rawLines, index, from) {
  let text = rawLines[index].slice(from);
  for (const next of rawLines.slice(index + 1, index + MAX_ATTRIBUTE_LINES)) {
    if (text.split("(").length <= text.split(")").length) break;
    text += ` ${next.trim()}`;
  }
  return text;
}

function readAttributes({ kind, rawLines, index, line }) {
  const attribute = ATTRIBUTES[kind];
  const match = attribute?.pattern.exec(line.code);
  if (!match) return [];
  const text = readAttributeText(rawLines, index, match.index);
  const [justification = ""] = JUSTIFICATION_RE.exec(text) ?? [];
  const strings = [...text.replace(justification, "").matchAll(STRING_RE)].map(
    ([, double, single]) => double ?? single,
  );
  const rules = attribute.readRules(strings);
  return [
    {
      tool: attribute.tool,
      canNameRule: true,
      rules: rules.length > 0 ? rules : [""],
      explanation: [justification, ...line.comments].join("\n"),
    },
  ];
}

function readPragma(kind, line) {
  const match = kind === "csharp" ? CSHARP_PRAGMA_RE.exec(line.code) : null;
  if (!match) return [];
  return [
    {
      tool: "#pragma warning",
      canNameRule: true,
      rules: splitRules(match.groups.rules),
      explanation: line.comments.join("\n"),
    },
  ];
}

export function scanInlineSuppressions(filePath, content) {
  const kind = kindOf(filePath, content);
  if (!kind || !ANY_SUPPRESSION_RE.test(content)) return [];
  const directives = DIRECTIVES.filter(({ kinds }) => kinds.has(kind));
  const rawLines = content.split(/\r?\n/u);
  const lines = lexLines(content, kind);
  const readings = lines.map((line, index) => [
    ...readDirectives(line.comments, directives),
    ...readPragma(kind, line),
    ...readAttributes({ kind, rawLines, index, line }),
  ]);
  return readings.flatMap((found, index) => {
    if (found.length === 0) return [];
    const above = commentRunAbove(lines, index, (at) => readings[at].length > 0);
    return found
      .map((reading) => ({ ...reading, explanation: `${reading.explanation}\n${above}` }))
      .flatMap(suppressionsIn)
      .map((suppression) => ({ ...suppression, line: index + 1 }));
  });
}
