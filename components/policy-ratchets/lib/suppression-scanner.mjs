import {
  ALLOW_MARKER_RE,
  canMarkerAllow,
  isReasonEnough,
  joinReasons,
  readReason,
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
    gdscript: "gd",
    sql: "sql",
    wgsl: "wgsl",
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
const ANNOTATION_NAME_RE = /@\s*\w+(?:\s*\.\s*\w+)*/gu;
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
    pattern: /@\s*(?:java\s*\.\s*lang\s*\.\s*)?SuppressWarnings\s*\(/gu,
    isInBrackets: false,
    readRules: (strings) => strings,
  },
  gdscript: {
    tool: "gdscript",
    pattern: /@warning_ignore(?:_start)?\s*\(/gu,
    isInBrackets: false,
    scopeOf: (opening) => (opening.startsWith("@warning_ignore_start") ? WHOLE_FILE : ""),
    readRules: (strings) => strings,
  },
  wgsl: {
    tool: "wgsl",
    pattern: /@?\bdiagnostic\s*\(/gu,
    isInBrackets: false,
    scopeOf: (opening) => (opening.startsWith("@") ? "" : WHOLE_FILE),
    readFromText: (text) => {
      const open = text.indexOf("(");
      if (open < 0) return null;
      const inner = text.slice(open + 1);
      const comma = inner.indexOf(",");
      if (comma < 0) return null;
      if (inner.slice(0, comma).trim() !== "off") return null;
      let rule = inner.slice(comma + 1).trim();
      if (rule.endsWith(",")) rule = rule.slice(0, -1).trim();
      return rule ? [rule] : [];
    },
  },
};
const ANY_SUPPRESSION_RE =
  /disable|ignore|code generated|cant-fail-ok|pyright|@ts-|noqa|pragma|nosec|nosemgrep|nolint|suppress|selene|skip|gitleaks|literal-ban|spellchecker:off|rubocop|configure-file|gdformat|fmt\s*:\s*off|diagnostic\s*\(/iu;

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

function suppressionsIn({ rules, reason, ...reading }) {
  const isEnough = isReasonEnough(reason, reading);
  const mustNameOne = (rule) => rule === "" && reading.canNameRule;
  return [...new Set(rules.length > 0 ? rules.map(nameOneRule) : [""])].map((rule) => ({
    tool: reading.tool,
    rule,
    scope: reading.scope ?? "",
    guardedLine: reading.guardedLine,
    reasonHome: reading.reasonHome,
    needsLink: reading.needsLink,
    isExplained: !mustNameOne(rule) && isEnough,
    mustNameRule: mustNameOne(rule),
  }));
}

function readReasonsOfOthers(comments) {
  const reasons = comments.map(readReason);
  const firstWithCategory = reasons
    .flatMap(({ category }, index) => (category ? [{ category, index }] : []))
    .slice(0, 2);
  const linkCount = reasons.filter(({ hasLink }) => hasLink).length;
  return (own) => ({
    category: firstWithCategory.find(({ index }) => index !== own)?.category,
    hasLink: linkCount > Number(reasons[own].hasLink),
  });
}

function reasonsInComments({ reasonHome }, ownRest, readOthers) {
  if (reasonHome === "anywhere") return [readReason(ownRest), readOthers()];
  if (reasonHome === "ownComment") return [readReason(ownRest)];
  return reasonHome === "nextComment" ? [readOthers()] : [];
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
  const lastLine = lastLineAboveTarget(place);
  let reasonOfOthers;
  const readOthers = (own) => {
    reasonOfOthers ??= readReasonsOfOthers(line.comments);
    return reasonOfOthers(own);
  };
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
        lastLine,
        rules: found.readRules(match.groups?.rules),
        reasonHome: found.reasonHome,
        needsLink: found.needsLink,
        isBroken: found.reasonHome === "aloneBelow" && rest.trim() !== "",
        reasons: reasonsInComments(found, rest, () => readOthers(index)),
      },
    ];
  });
}

function followBrackets(code, offset, { parentheses, unclosed, depth }) {
  const lastCodeAt = new Map();
  const names = code.replace(ANNOTATION_NAME_RE, (name) => " ".repeat(name.length));
  let depthNow = depth;
  for (let at = 0; at < names.length; at += 1) {
    const character = names[at];
    if (character === "(") {
      const parenthesis = { depth: depthNow };
      parentheses.set(offset + at, parenthesis);
      unclosed.push(parenthesis);
    } else if (character === ")" && unclosed.length > 0) {
      unclosed.pop().closedAt = offset + at;
    }
    if ("([".includes(character)) depthNow += 1;
    else if (")]".includes(character)) depthNow -= 1;
    else if (character.trim() !== "") lastCodeAt.set(depthNow, offset + at);
  }
  return { lastCodeAt, depth: depthNow };
}

function readAttributeWindow({ rawLines, lines, index }) {
  const rawWindow = rawLines.slice(index, index + MAX_ATTRIBUTE_LINES);
  const parentheses = new Map();
  const unclosed = [];
  const windowLines = [];
  let offset = 0;
  let depth = 0;
  for (const [row, raw] of rawWindow.entries()) {
    const code = lines[index + row].code.padEnd(raw.length).slice(0, raw.length);
    const line = followBrackets(code, offset, { parentheses, unclosed, depth });
    windowLines.push(line);
    depth = line.depth;
    offset += raw.length + 1;
  }
  return { text: rawWindow.join(" "), parentheses, windowLines };
}

function findLastLine({ windowLines }, { isInBrackets }, { from, depth }) {
  const closing = windowLines.findIndex((line) => line.depth <= depth);
  const last = closing < 0 ? windowLines.length - 1 : closing;
  const outerDepth = isInBrackets ? depth - 1 : depth;
  const hasCodeAfter = windowLines
    .slice(0, last + 1)
    .some(({ lastCodeAt }) => lastCodeAt.get(outerDepth) > from);
  return hasCodeAfter ? undefined : last;
}

function readAttributes({ kind, rawLines, lines, index, line }) {
  const attribute = ATTRIBUTES[kind];
  const matches = attribute ? [...line.code.matchAll(attribute.pattern)] : [];
  if (matches.length === 0) return [];
  const window = readAttributeWindow({ rawLines, lines, index });
  const assemblyScope = ASSEMBLY_TARGET_RE.test(line.code) ? "the whole assembly" : "";
  const reasonInComments = readReason(line.comments.join("\n"));
  let readUntil = 0;
  return matches.flatMap(({ 0: opening, index: from }) => {
    if (from < readUntil) return [];
    const openParen = opening.indexOf("(");
    const { depth, closedAt = window.text.length } = window.parentheses.get(from + openParen);
    readUntil = closedAt;
    const text = window.text.slice(from, closedAt);
    const [justification = ""] = JUSTIFICATION_RE.exec(text) ?? [];
    const strings = [...text.replace(justification, "").matchAll(STRING_RE)].map(
      ([, double, single]) => double ?? single,
    );
    const lastRow = findLastLine(window, attribute, { from, depth });
    const scope = attribute.scopeOf ? attribute.scopeOf(opening) : assemblyScope;
    const rules = attribute.readFromText
      ? attribute.readFromText(text)
      : attribute.readRules(strings);
    if (rules === null) return [];
    return [
      {
        tool: attribute.tool,
        canNameRule: true,
        scope,
        lastLine: lastRow === undefined ? undefined : index + lastRow,
        rules,
        reasonHome: "anywhere",
        reasons: [readReason(justification), reasonInComments],
      },
    ];
  });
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
      reasons: [readReason(line.comments.join("\n"))],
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
      reasons: [],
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
        reasons: [readReason(rawLine.replace(pattern, "\n"))],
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
    const above = readReason(commentRunAbove(lines, index, (at) => readings[at].length > 0));
    return found
      .map(({ isBroken, reasons, lastLine, ...reading }) => ({
        ...reading,
        guardedLine: nextCode[lastLine] ?? "",
        reason: joinReasons(isBroken ? [] : [...reasons, above]),
      }))
      .flatMap(suppressionsIn)
      .map((suppression) => ({ ...suppression, line: index + 1 }));
  });
}
