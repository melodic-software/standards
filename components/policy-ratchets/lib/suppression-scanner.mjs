import {
  ALLOW_MARKER_RE,
  canMarkerAllow,
  hasCategoryAndReason,
} from "../../literal-ban-policy/lib/exceptions.mjs";
import { isWorkflowOrAction } from "../../literal-ban-policy/lib/repository-paths.mjs";
import { EXEMPTION_RE, isExemptible } from "./cant-fail-configs.mjs";
import { DIRECTIVES, isSwitchedOff, nameOneRule, WHOLE_FILE } from "./suppression-directives.mjs";
import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";

const KIND_BY_EXTENSION = new Map(
  Object.entries({
    js: "js jsx mjs cjs ts tsx mts cts vue svelte scss json jsonc",
    css: "css",
    python: "py pyi",
    shell: "sh bash ksh bats",
    csharp: "cs",
    go: "go",
    powershell: "ps1 psm1 psd1",
    markdown: "md markdown",
    html: "html htm",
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

export const LITERAL_BAN_MARKER = "literal-ban";
const RAW_MARKERS = [
  {
    tool: "gitleaks",
    pattern: /gitleaks[:]allow/u,
    needsLink: false,
    isRead: () => true,
    isOwnTarget: true,
  },
  { tool: "cant-fail-ok", pattern: EXEMPTION_RE, needsLink: true, isRead: isExemptible },
  {
    tool: LITERAL_BAN_MARKER,
    pattern: ALLOW_MARKER_RE,
    namesRule: canMarkerAllow,
    needsLink: false,
    isRead: (filePath) => !isWorkflowOrAction(filePath),
  },
];
const MARKUP_COMMENT_BRACES_RE = /^\{\s*\}$/u;
const PLAIN_COMMENT_RE = /^\s*(?:#|\/\/|<!--|;|--)/u;
const COMMENT_LEAD_RE = /^\/?[\s*#]*/u;
const CSHARP_PRAGMA_RE = /^\s*#\s*pragma\s+warning\s+disable\b(?<rules>.*)$/u;
const CSHARP_RESTORE_RE = /^\s*#\s*pragma\s+warning\s+restore\b/u;
const ASSEMBLY_TARGET_RE = /\[\s*(?:assembly|module)\s*:/u;
const MARKDOWNLINT_CONFIG_RE = /^\s*markdownlint-configure-file\b/iu;
const STRING_RE = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/gu;
const JUSTIFICATION_RE = /\bJustification\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/iu;
const MAX_ATTRIBUTE_LINES = 10;
const ANNOTATION_NAME_RE = /@[\w.]+/gu;
const ruleIdOf = (text = "") => text.split(":", 1)[0].trim();
const ATTRIBUTES = {
  csharp: {
    tool: "SuppressMessage",
    pattern: /\b(?:Unconditional)?SuppressMessage(?:Attribute)?\s*\(/gu,
    isInBrackets: true,
    readRules: (strings) => [ruleIdOf(strings[1])],
  },
  powershell: {
    tool: "PSScriptAnalyzer",
    pattern: /\bSuppressMessage(?:Attribute)?\s*\(/giu,
    isInBrackets: true,
    readRules: (strings) => [ruleIdOf(strings[0])],
  },
  java: {
    tool: "SuppressWarnings",
    pattern: /@(?:java\.lang\.)?SuppressWarnings\s*\(/gu,
    isInBrackets: false,
    readRules: (strings) => strings,
  },
};
const ANY_SUPPRESSION_RE =
  /disable|ignore|code generated|cant-fail-ok|pyright|@ts-|noqa|pragma|nosec|nosemgrep|nolint|suppress|selene|skip|gitleaks|literal-ban|spellchecker:off|rubocop|configure-file/iu;

export function kindOf(filePath, content) {
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  if (KIND_BY_NAME.has(name)) return KIND_BY_NAME.get(name);
  if (name.startsWith("Dockerfile.")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  if (dot > 0) return KIND_BY_EXTENSION.get(name.slice(dot + 1).toLowerCase());
  const [shebang] = /^#![^\r\n]*/u.exec(content) ?? [];
  return shebang && KIND_BY_SHEBANG.find(([pattern]) => pattern.test(shebang))?.[1];
}

export function removeComments(filePath, content) {
  const kind = kindOf(filePath, content) ?? "list";
  if (kind === "markdown") return content;
  return lexLines(content, kind)
    .map(({ uncommented }) => uncommented)
    .join("\n");
}

function suppressionsIn({ rules, explanation, ...reading }) {
  const mustNameOne = (rule) => rule === "" && reading.canNameRule;
  return [...new Set(rules.length > 0 ? rules.map(nameOneRule) : [""])].map((rule) => ({
    tool: reading.tool,
    rule,
    scope: reading.scope ?? "",
    guardedLine: reading.guardedLine,
    reasonHome: reading.reasonHome,
    needsLink: reading.needsLink,
    isExplained: !mustNameOne(rule) && hasCategoryAndReason(explanation, reading),
    mustNameRule: mustNameOne(rule),
  }));
}

function explainInComments({ reasonHome }, ownRest, otherComments) {
  const others = otherComments.join("\n");
  if (reasonHome === "anywhere") return `${ownRest}\n${others}`;
  if (reasonHome === "ownComment") return ownRest;
  return reasonHome === "nextComment" ? others : "";
}

function holdsOnlyComments({ comments, uncommented }) {
  const rest = uncommented.trim();
  return comments.length > 0 && (rest === "" || MARKUP_COMMENT_BRACES_RE.test(rest));
}

function lastLineAboveTarget({ line, index }) {
  return holdsOnlyComments(line) ? index : undefined;
}

function readDirectives(place, directives) {
  const { line, isTop } = place;
  return line.comments.flatMap((comment, index) => {
    const textOf = ({ allowsLead }) =>
      allowsLead ? comment.replace(COMMENT_LEAD_RE, "") : comment;
    const found = directives.find(
      (candidate) =>
        (isTop || !candidate.isReadOnlyAtTop) && candidate.pattern.test(textOf(candidate)),
    );
    if (!found) return [];
    const text = textOf(found);
    const match = found.pattern.exec(text);
    const rest = text.slice(match[0].length);
    const isWholeFile = found.wholeFile.test(match[0]) || (isTop && found.isWholeFileAtTop);
    return [
      {
        tool: found.tool,
        canNameRule: found.canNameRule,
        scope: isWholeFile ? WHOLE_FILE : "",
        lastLine: lastLineAboveTarget(place),
        rules: found.readRules(match.groups?.rules),
        reasonHome: found.reasonHome,
        needsLink: found.needsLink,
        isBroken: found.reasonHome === "aloneBelow" && rest.trim() !== "",
        explanation: explainInComments(found, rest, line.comments.toSpliced(index, 1)),
      },
    ];
  });
}

function readAttributeText(rawLines, index, from) {
  let text = rawLines[index].slice(from);
  let lastLine = index;
  for (const next of rawLines.slice(index + 1, index + MAX_ATTRIBUTE_LINES)) {
    if (text.split("(").length <= text.split(")").length) break;
    text += ` ${next}`;
    lastLine += 1;
  }
  return { text, lastLine };
}

function hasCodeAfterAttribute(code, { isInBrackets }) {
  let depth = isInBrackets ? 1 : 0;
  let outside = "";
  for (const character of code) {
    if ("([".includes(character)) depth += 1;
    else if (")]".includes(character)) depth -= 1;
    else if (depth === 0) outside += character;
  }
  return outside.replace(ANNOTATION_NAME_RE, "").trim() !== "";
}

function cutAtClosingParenthesis(text, code) {
  let depth = 0;
  for (let at = 0; at < code.length; at += 1) {
    if (code[at] === "(") depth += 1;
    else if (code[at] === ")") depth -= 1;
    else continue;
    if (depth === 0) return text.slice(0, at);
  }
  return text;
}

function readAttribute({ rawLines, lines, index, line }, attribute, from) {
  const { text, lastLine } = readAttributeText(rawLines, index, from);
  const code = lines
    .slice(index, lastLine + 1)
    .map((covered, offset) => covered.code.padEnd(rawLines[index + offset].length))
    .join(" ")
    .slice(from);
  const ownText = cutAtClosingParenthesis(text, code);
  const [justification = ""] = JUSTIFICATION_RE.exec(ownText) ?? [];
  const strings = [...ownText.replace(justification, "").matchAll(STRING_RE)].map(
    ([, double, single]) => double ?? single,
  );
  return {
    tool: attribute.tool,
    canNameRule: true,
    scope: ASSEMBLY_TARGET_RE.test(line.code) ? "the whole assembly" : "",
    lastLine: hasCodeAfterAttribute(code, attribute) ? undefined : lastLine,
    rules: attribute.readRules(strings),
    reasonHome: "anywhere",
    explanation: [justification, ...line.comments].join("\n"),
  };
}

function readAttributes(place) {
  const attribute = ATTRIBUTES[place.kind];
  if (!attribute) return [];
  return [...place.line.code.matchAll(attribute.pattern)].map(({ index }) =>
    readAttribute(place, attribute, index),
  );
}

function readPragma({ kind, line, index, lastRestore }) {
  const match = kind === "csharp" ? CSHARP_PRAGMA_RE.exec(line.code) : null;
  if (!match) return [];
  return [
    {
      tool: "#pragma warning",
      canNameRule: true,
      scope: index > lastRestore ? WHOLE_FILE : "",
      lastLine: index,
      rules: match.groups.rules.split(/[\s,]+/u).filter(Boolean),
      reasonHome: "anywhere",
      explanation: line.comments.join("\n"),
    },
  ];
}

function readRulesOff(json) {
  try {
    return Object.entries(JSON.parse(json))
      .filter(([, value]) => isSwitchedOff(value) || isSwitchedOff(value?.enabled))
      .map(([rule]) => rule);
  } catch {
    return [];
  }
}

function readMarkdownlintConfig({ kind, rawLines, index, line }) {
  if (kind !== "markdown" || !line.comments.some((text) => MARKDOWNLINT_CONFIG_RE.test(text))) {
    return [];
  }
  const end = rawLines.findIndex((text, at) => at >= index && text.includes("-->"));
  const text = rawLines.slice(index, end + 1).join("\n");
  const rules = readRulesOff(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  if (rules.length === 0) return [];
  return [
    {
      tool: "markdownlint",
      canNameRule: true,
      scope: WHOLE_FILE,
      rules,
      reasonHome: "above",
      explanation: "",
    },
  ];
}

function readRawMarkers(place, markers) {
  const rawLine = place.rawLines[place.index];
  return markers.flatMap(({ tool, pattern, namesRule, needsLink, isOwnTarget }) => {
    const match = pattern.exec(rawLine);
    if (!match) return [];
    const rule = match.groups?.rules?.toLowerCase();
    if (rule !== undefined && !namesRule(rule)) return [];
    return [
      {
        tool,
        lastLine: isOwnTarget ? undefined : lastLineAboveTarget(place),
        canNameRule: rule !== undefined,
        rules: rule ? [rule] : [],
        reasonHome: "anywhere",
        needsLink,
        explanation: rawLine.replace(pattern, "\n"),
      },
    ];
  });
}

const readPlainLine = (text) =>
  PLAIN_COMMENT_RE.test(text)
    ? { code: "", comments: [text], uncommented: "" }
    : { code: text, comments: [], uncommented: text };

function readNextCodeLines(lines, rawLines) {
  const nextCode = [];
  let next = "";
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    nextCode[at] = next;
    if (!holdsOnlyComments(lines[at])) next = rawLines[at].trim() || next;
  }
  return nextCode;
}

export function scanInlineSuppressions(filePath, content) {
  if (!ANY_SUPPRESSION_RE.test(content)) return [];
  const kind = kindOf(filePath, content);
  const directives = DIRECTIVES.filter(({ kinds }) => kinds.has(kind));
  const markers = RAW_MARKERS.filter(({ isRead }) => isRead(filePath));
  const rawLines = content.split(/\r?\n/u);
  const lines = kind ? lexLines(content, kind) : rawLines.map(readPlainLine);
  const firstCode = lines.findIndex(({ code }) => code.trim() !== "");
  const lastRestore = lines.findLastIndex(({ code }) => CSHARP_RESTORE_RE.test(code));
  const readings = lines.map((line, index) => {
    const isTop = firstCode < 0 || index < firstCode;
    const place = { kind, rawLines, lines, index, line, isTop, lastRestore };
    return [
      ...readDirectives(place, directives),
      ...readPragma(place),
      ...readAttributes(place),
      ...readMarkdownlintConfig(place),
      ...readRawMarkers(place, markers),
    ];
  });
  const nextCode = readNextCodeLines(lines, rawLines);
  return readings.flatMap((found, index) => {
    if (found.length === 0) return [];
    const above = commentRunAbove(lines, index, (at) => readings[at].length > 0);
    return found
      .map(({ isBroken, explanation, lastLine, ...reading }) => ({
        ...reading,
        guardedLine: nextCode[lastLine] ?? "",
        explanation: isBroken ? "" : `${explanation}\n${above}`,
      }))
      .flatMap(suppressionsIn)
      .map((suppression) => ({ ...suppression, line: index + 1 }));
  });
}
