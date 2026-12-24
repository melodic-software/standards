import { readFileSync } from "node:fs";
import path from "node:path";

import {
  isSwitchedOff,
  nameOneRule,
  readShellcheckRules,
  WHOLE_FILE,
} from "./suppression-directives.mjs";
import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";
import { hasCategoryAndReason } from "./suppression-scanner.mjs";
import { stripTrailingComment } from "./trailing-comments.mjs";

const NEWLINE = "\n";
const STRING_PATTERN = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
const tokenPattern = (comment, bare) =>
  new RegExp(String.raw`\n|${comment}|${STRING_PATTERN}|[[\]{},=]|${bare}|:`, "gu");
const SYNTAXES = {
  js: {
    tokens: tokenPattern(String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`, String.raw`[^\s[\]{},=:"'/]+`),
    comment: /^\/[/*]/u,
    separator: ":",
  },
  toml: {
    tokens: tokenPattern("#[^\n]*", String.raw`[^\s[\]{},="'#]+`),
    comment: /^#/u,
    separator: "=",
  },
  yaml: {
    tokens: tokenPattern(
      String.raw`(?<=\s)#[^\n]*`,
      String.raw`(?:[^\s[\]{},"':]|:(?=[^\s[\]{},"']))+`,
    ),
    comment: /^#/u,
    separator: ":",
  },
};

const unquote = (text) => text.replace(/^("""|'''|"|')([\s\S]*)\1$/u, "$2");

function tokenize(text, { tokens, comment }, firstLine = 1) {
  let line = firstLine;
  return [...text.matchAll(tokens)].flatMap(([token]) => {
    const start = line;
    line += token.split(NEWLINE).length - 1;
    return comment.test(token) ? [] : [{ text: token, line: start }];
  });
}

function nextToken(cursor) {
  while (cursor.tokens[cursor.at]?.text === NEWLINE) cursor.at += 1;
  const token = cursor.tokens[cursor.at];
  cursor.at += 1;
  return token;
}

function readKey(cursor, first) {
  const segments = [];
  let token = first;
  while (token && token.text !== cursor.separator) {
    const isQuoted = /^["']/u.test(token.text);
    const names =
      isQuoted || cursor.separator === ":" ? [unquote(token.text)] : token.text.split(".");
    segments.push(...names.filter(Boolean));
    token = nextToken(cursor);
  }
  return segments;
}

function readMembers(cursor, path, close) {
  let position = 0;
  for (let token = nextToken(cursor); token && token.text !== close; token = nextToken(cursor)) {
    if (token.text === ",") continue;
    if (close === "}") {
      readValue(cursor, [...path, ...readKey(cursor, token)]);
      continue;
    }
    cursor.at -= 1;
    readValue(cursor, [...path, position]);
    position += 1;
  }
}

function readValue(cursor, path) {
  const token = nextToken(cursor);
  if (!token) return;
  if (token.text === "[") readMembers(cursor, path, "]");
  else if (token.text === "{") readMembers(cursor, path, "}");
  else cursor.entries.push({ path, value: unquote(token.text), line: token.line });
}

function readFlowEntries(text, syntax, { path = [], line = 1 } = {}) {
  const { separator } = syntax;
  const cursor = { tokens: tokenize(text, syntax, line), at: 0, separator, entries: [] };
  readValue(cursor, path);
  return cursor.entries;
}

function readTomlTable(cursor) {
  const names = [];
  while (cursor.at < cursor.tokens.length && cursor.tokens[cursor.at].text !== NEWLINE) {
    const { text } = cursor.tokens[cursor.at];
    if (!/^[[\]]$/u.test(text)) {
      names.push(...(/^["']/u.test(text) ? [unquote(text)] : text.split(".").filter(Boolean)));
    }
    cursor.at += 1;
  }
  return names;
}

function readTomlEntries(text) {
  const { separator } = SYNTAXES.toml;
  const cursor = { tokens: tokenize(text, SYNTAXES.toml), at: 0, separator, entries: [] };
  let table = [];
  for (let token = nextToken(cursor); token; token = nextToken(cursor)) {
    if (token.text === "[") table = readTomlTable(cursor);
    else readValue(cursor, [...table, ...readKey(cursor, token)]);
  }
  return cursor.entries;
}

function enclosingFrames(frames, indent, isItem) {
  return frames.filter(
    (frame) => frame.indent < indent || (isItem && !frame.isItem && frame.indent === indent),
  );
}

const YAML_ITEM_RE = /^-(?:\s+|$)/u;
const YAML_PLAIN_RE = /^[^\s[\]{},"'#]/u;
const YAML_KEY_RE = /^("[^"]*"|'[^']*'|[^\s"'#[\]{},][^#]*?)\s*:(?=\s|$)\s*/u;

function readYamlLine(rawLine, line, frames) {
  let indent = rawLine.search(/\S|$/u);
  let rest = rawLine.slice(indent);
  let enclosing = enclosingFrames(frames, indent, YAML_ITEM_RE.test(rest));
  for (let item = YAML_ITEM_RE.exec(rest); item; item = YAML_ITEM_RE.exec(rest)) {
    enclosing = [...enclosing, { indent, name: line, isItem: true }];
    indent += item[0].length;
    rest = rest.slice(item[0].length);
  }
  const key = YAML_KEY_RE.exec(rest);
  if (!key) return { frames: enclosing, value: rest };
  const frame = { indent, name: unquote(key[1]), isItem: false };
  return { frames: [...enclosing, frame], value: rest.slice(key[0].length) };
}

function readYamlEntries(text) {
  let frames = [];
  return text.split(/\r?\n/u).flatMap((rawLine, index) => {
    if (/^\s*(?:#|$)/u.test(rawLine)) return [];
    const line = index + 1;
    const read = readYamlLine(rawLine, line, frames);
    const { value } = read;
    frames = read.frames;
    const path = frames.map(({ name }) => name);
    const elementLine = frames.find(({ isItem }) => isItem)?.name ?? line;
    const isContinuedList = value === rawLine.trimStart();
    const entries =
      YAML_PLAIN_RE.test(value) && !isContinuedList
        ? [{ path, value: stripTrailingComment(value).trimEnd(), line }]
        : readFlowEntries(` ${value}`, SYNTAXES.yaml, { path, line });
    return entries.map((entry) => ({ ...entry, elementLine }));
  });
}

const XML_LIST_RES = [
  /<(?<name>\w+)(?:\s(?:"[^"<]*"|'[^'<]*'|[^<>"'])*)?>(?<list>[^<]*)/dgu,
  /\b(?<name>NoWarn)\s*=\s*(?<quote>["'])(?<list>[^<]*?)\k<quote>/dgiu,
  /<(?<name>Rule)\b(?=[^<>]*\sAction\s*=\s*["'](?:None|Hidden)["'])[^<>]*?\sId\s*=\s*["'](?<list>[^<"']*)/dgiu,
];

const MSBUILD_WORD_RE = /\$\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[^\s;,]+/gu;

const countNewlines = (text) => text.split(NEWLINE).length - 1;

function readXmlWords(code, pattern) {
  let line = 1;
  let from = 0;
  return [...code.matchAll(pattern)].flatMap(({ groups: { name, list }, indices }) => {
    const [listAt] = indices.groups.list;
    line += countNewlines(code.slice(from, listAt));
    from = listAt;
    const elementLine = line - countNewlines(code.slice(code.lastIndexOf("<", listAt), listAt));
    return [...list.matchAll(MSBUILD_WORD_RE)].map(({ 0: value, index }) => {
      line += countNewlines(code.slice(from, listAt + index));
      from = listAt + index;
      return { path: [name], value, line, elementLine };
    });
  });
}

function readXmlEntries(text) {
  const code = lexLines(text, "xml")
    .map(({ uncommented }) => uncommented.replace(/<!\[CDATA\[|\]\]>/gu, ""))
    .join(NEWLINE);
  return XML_LIST_RES.flatMap((pattern) => readXmlWords(code, pattern));
}

const SECTION_RE = /^\[(?<globs>(?:[^#;]|\\[#;])+)\]\s*(?:[#;]|$)/u;

function readListEntries(text) {
  let globs = "";
  return text.split(/\r?\n/u).flatMap((rawLine, index) => {
    const value = rawLine.trim();
    globs = SECTION_RE.exec(value)?.groups.globs ?? globs;
    return value === "" || value.startsWith("#") ? [] : [{ path: [globs], value, line: index + 1 }];
  });
}

const READERS = {
  js: (text) => readFlowEntries(text, SYNTAXES.js),
  toml: readTomlEntries,
  xml: readXmlEntries,
  yaml: readYamlEntries,
  list: readListEntries,
  analyzerConfig: readListEntries,
};

const PATH_EXCLUDE = "excluded paths";
const EVERY_RULE = "all";
const EVERY_FILE = "every file";

function selectZizmor({ path: [root, rule, setting], value }) {
  if (root !== "rules") return [];
  const tool = "zizmor config";
  if (setting === "disable" && value === "true") return [{ tool, rule, scope: "every workflow" }];
  if (setting !== "ignore") return [];
  return [{ tool, rule, scope: /:\d/u.test(value) ? "" : WHOLE_FILE }];
}

const scopeOfPattern = (pattern) => (/[!*?[{]/u.test(pattern) ? pattern : "");

const RUFF_PREFIX_RE = /^(?!ALL$)(?:PL[A-Z]?\d{0,3}|(?!PL)[A-Z]+\d{0,2})$/u;

const readRuffSelector = (selector) =>
  RUFF_PREFIX_RE.test(selector)
    ? { rule: `every ${selector} rule`, mustNameRule: true }
    : { rule: selector };

function selectRuff({ path: keys, value }) {
  const [setting, pattern] = keys[0] === "lint" ? keys.slice(1) : keys;
  if (/^(?:extend-)?per-file-ignores$/u.test(setting)) {
    return [
      {
        tool: "ruff per-file-ignores",
        ...readRuffSelector(value),
        scope: scopeOfPattern(pattern),
      },
    ];
  }
  if (/^(?:extend-)?ignore$/u.test(setting)) {
    return [{ tool: "ruff ignore", ...readRuffSelector(value) }];
  }
  const isExclude = /^(?:extend-)?exclude$/u.test(setting);
  return isExclude ? [{ tool: "ruff", rule: PATH_EXCLUDE, scope: value }] : [];
}

function selectPyproject({ path: [root, tool, ...keys], value }) {
  return root === "tool" && tool === "ruff" ? selectRuff({ path: keys, value }) : [];
}

const STANDARD_BIOME_CONFIG = path.resolve(import.meta.dirname, "../../biome/biome.json");
const LANGUAGES_OFF_BY_STANDARD = new Set(
  Object.entries(JSON.parse(readFileSync(STANDARD_BIOME_CONFIG, "utf8")))
    .filter(([, settings]) => isSwitchedOff(settings?.linter?.enabled))
    .map(([language]) => language),
);

function readBiomeSwitch(keys, value) {
  if (keys.at(-1) === "enabled" && keys.at(-2) === "linter" && value === "false") {
    const language = keys.at(-3);
    if (LANGUAGES_OFF_BY_STANDARD.has(language)) return "";
    return language ? `${language} linter` : EVERY_RULE;
  }
  if (keys[0] !== "linter" || keys[1] !== "rules" || keys.includes("options")) return "";
  const names = keys.slice(2).filter((name) => name !== "level");
  const isPresetOff =
    (names.at(-1) === "recommended" && value === "false") ||
    (names.at(-1) === "preset" && value === "none");
  if (isPresetOff && names.length === 1) return EVERY_RULE;
  return value === "off" || isPresetOff ? names.join("/") : "";
}

function readOverrideScopes(position, entries) {
  const patterns = entries
    .filter(({ path: keys }) => keys[1] === position && keys[2] === "includes")
    .map(({ value }) => value)
    .filter((pattern) => !pattern.startsWith("!"));
  return patterns.length > 0 ? patterns.map(scopeOfPattern) : ["**"];
}

function selectBiome({ path: keys, value }, entries) {
  if (/^(?:files|linter)\.includes\.\d+$/u.test(keys.join("."))) {
    return value.startsWith("!") ? [{ tool: "biome", rule: PATH_EXCLUDE, scope: value }] : [];
  }
  const isOverride = keys[0] === "overrides";
  const rule = readBiomeSwitch(isOverride ? keys.slice(2) : keys, value);
  if (!rule) return [];
  if (!isOverride) return [{ tool: "biome config", rule }];
  return readOverrideScopes(keys[1], entries).map((scope) => ({
    tool: "biome override",
    rule,
    scope,
  }));
}

function selectMarkdownlintRules({ path: keys, value }) {
  const isRuleOff = value === "false" && (keys.length === 1 || keys[1] === "enabled");
  return isRuleOff ? [{ tool: "markdownlint config", rule: keys[0] }] : [];
}

function selectMarkdownlint({ path: [setting, ...keys], value }) {
  if (setting === "ignores") {
    return [{ tool: "markdownlint", rule: PATH_EXCLUDE, scope: value }];
  }
  return setting === "config" ? selectMarkdownlintRules({ path: keys, value }) : [];
}

function selectGolangciRule(entry, entries) {
  const place = entry.path.slice(0, 4).join("\0");
  const members = entries.filter(({ path: keys }) => keys.slice(0, 4).join("\0") === place);
  const { linters = [], conditions = [] } = Object.groupBy(members, ({ path: keys }) =>
    keys[4] === "linters" ? "linters" : "conditions",
  );
  const scope =
    conditions.map(({ path: keys, value }) => `${keys[4]} ${value}`).join(", ") || EVERY_FILE;
  if (linters.includes(entry)) return [{ tool: "golangci-lint config", rule: entry.value, scope }];
  const isUnnamed = linters.length === 0 && entry === members[0];
  return isUnnamed ? [{ tool: "golangci-lint config", rule: EVERY_RULE, scope }] : [];
}

function selectGolangci(entry, entries) {
  const { path: keys, value } = entry;
  const [root, section, setting] = keys;
  if (root === "linters" && section === "disable") {
    return [{ tool: "golangci-lint config", rule: value }];
  }
  if (!/^(?:linters|formatters)$/u.test(root) || section !== "exclusions") return [];
  switch (setting) {
    case "rules":
      return selectGolangciRule(entry, entries);
    case "presets":
      return [{ tool: "golangci-lint config", rule: `the preset ${value}` }];
    case "generated":
      return value === "lax" ? [{ tool: "golangci-lint config", rule: "generated: lax" }] : [];
    case "paths":
      return [{ tool: "golangci-lint", rule: PATH_EXCLUDE, scope: value }];
    case "paths-except":
      return [{ tool: "golangci-lint", rule: PATH_EXCLUDE, scope: `all but ${value}` }];
    default:
      return [];
  }
}

function selectGitleaks({ value }) {
  const fingerprint = stripTrailingComment(value).trimEnd();
  return [{ tool: "gitleaks", rule: fingerprint.split(":").at(-2) ?? "" }];
}

function selectShellcheck({ value }) {
  return readShellcheckRules(` ${value.split("#", 1)[0]}`).map((rule) => ({
    tool: "shellcheckrc",
    rule,
  }));
}

const ANALYZER_OFF_RE =
  /^dotnet_(?:diagnostic\.(?<rule>[^.\s]+)|analyzer_diagnostic(?:\.(?<category>category-[^.\s]+))?)\.severity\s*[=:]\s*(?:none|silent)\b/iu;

function selectAnalyzerConfig({ path: [globs], value }) {
  const tool = "analyzer config";
  if (/^generated_code\s*[=:]\s*true\b/iu.test(value)) {
    return [{ tool, rule: "generated_code", scope: globs || EVERY_FILE }];
  }
  const { groups } = ANALYZER_OFF_RE.exec(value) ?? {};
  if (!groups) return [];
  const rule = groups.rule ?? groups.category ?? EVERY_RULE;
  return [{ tool, rule, scope: globs ? scopeOfPattern(globs) : EVERY_FILE }];
}

const NO_WARN_RE = /^(?:NoWarn|MSBuildWarningsAsMessages)$/iu;
const EVERY_ANALYZER_OFF_RE =
  /^(?:RunAnalyzers(?:DuringBuild)?=(?:false|off|no|!true)|WarningLevel=0)$/iu;
const ANALYZER_SET_OFF_RE =
  /^(?:(?:EnableNETAnalyzers|EnforceCodeStyleInBuild|EnableStandardsAnalyzers)=(?:false|off|no|!true)|AnalysisMode\w*=none|AnalysisLevel\w*=(?:[\w.]+-)?none)$/iu;

function selectMsbuild({ path: [name], value }) {
  if (value.startsWith("$(")) return [];
  if (NO_WARN_RE.test(name)) return [{ tool: "NoWarn", rule: value }];
  if (/^rule$/iu.test(name)) return [{ tool: "ruleset", rule: value }];
  const setting = `${name}=${value}`;
  if (EVERY_ANALYZER_OFF_RE.test(setting)) return [{ tool: "MSBuild", rule: EVERY_RULE }];
  return ANALYZER_SET_OFF_RE.test(setting) ? [{ tool: "MSBuild", rule: name }] : [];
}

const CONFIGS = [
  {
    name: /^\.editorconfig$|\.globalconfig$/u,
    syntax: "analyzerConfig",
    select: selectAnalyzerConfig,
  },
  {
    name: /\.(?:\w*proj(?:\.user)?|props|targets|ruleset)$/iu,
    syntax: "xml",
    select: selectMsbuild,
  },
  { name: /^\.?shellcheckrc$/u, syntax: "list", select: selectShellcheck },
  { name: /^zizmor\.ya?ml$/u, syntax: "yaml", select: selectZizmor },
  { name: /^\.golangci\.ya?ml$/u, syntax: "yaml", select: selectGolangci },
  { name: /^\.gitleaksignore$/u, syntax: "list", select: selectGitleaks },
  { name: /^\.?ruff\.toml$/u, syntax: "toml", select: selectRuff },
  { name: /^pyproject\.toml$/u, syntax: "toml", select: selectPyproject },
  { name: /^\.?biome\.jsonc?$/u, syntax: "js", select: selectBiome },
  { name: /^\.markdownlint-cli2\.jsonc$/u, syntax: "js", select: selectMarkdownlint },
  { name: /^\.markdownlint-cli2\.ya?ml$/u, syntax: "yaml", select: selectMarkdownlint },
  { name: /^\.markdownlint\.jsonc?$/u, syntax: "js", select: selectMarkdownlintRules },
  { name: /^\.markdownlint\.ya?ml$/u, syntax: "yaml", select: selectMarkdownlintRules },
];

const isReason = (text) => hasCategoryAndReason(text, { needsLink: true });

function findReason({ lines, entries, syntax }, { tool, rule, line, elementLine = line }) {
  const ownText = lines[line - 1].comments.join(" ");
  if (READERS[syntax] !== readListEntries && isReason(ownText)) return { text: ownText, line };
  const isSameRule = (entry) => entry.tool === tool && entry.rule === rule;
  const groupLines = new Set(entries.filter(isSameRule).map((entry) => entry.line));
  let first = line;
  while (groupLines.has(first - 1)) first -= 1;
  return (
    [first, elementLine]
      .map((below) => ({ text: commentRunAbove(lines, below - 1), line: below - 1 }))
      .find(({ text }) => isReason(text)) ?? null
  );
}

export function scanConfigSuppressions(filePath, content) {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const config = CONFIGS.find(({ name }) => name.test(fileName));
  if (!config) return [];
  const { syntax, select } = config;
  const lines = lexLines(content, syntax);
  const settings = READERS[syntax](content);
  const entries = settings.flatMap((setting) =>
    select(setting, settings).map(({ tool, rule, scope = "", mustNameRule = false }) => ({
      tool,
      rule: nameOneRule(rule),
      scope,
      mustNameRule,
      line: setting.line,
      elementLine: setting.elementLine,
    })),
  );
  return entries.map((entry) => {
    const mustNameRule = entry.mustNameRule || entry.rule === "";
    const reason = mustNameRule ? null : findReason({ lines, entries, syntax }, entry);
    return { ...entry, reason, mustNameRule, isExplained: reason !== null, isConfig: true };
  });
}
