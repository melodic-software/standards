import { readFileSync } from "node:fs";
import path from "node:path";

import { hasCategoryAndReason } from "../../literal-ban-policy/lib/exceptions.mjs";
import {
  isSwitchedOff,
  nameOneRule,
  readShellcheckRules,
  WHOLE_FILE,
} from "./suppression-directives.mjs";
import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";
import { stripTrailingComment } from "./trailing-comments.mjs";

const NEWLINE = "\n";
const STRING_PATTERN = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
const YAML_STRING = String.raw`"(?:[^"\\]|\\[\s\S])*"|'(?:[^']|'')*'`;
const tokenPattern = (comment, bare, string = STRING_PATTERN) =>
  new RegExp(String.raw`\n|${comment}|${string}|[[\]{},=]|${bare}|:`, "gu");
const YAML_COLON_IN_WORD = String.raw`:(?=[^\s[\]{},"'])`;
const YAML_WORD = String.raw`(?:[^\s[\]{},"':]|${YAML_COLON_IN_WORD})(?:[^\s[\]{},:]|${YAML_COLON_IN_WORD})*`;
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
      String.raw`${YAML_WORD}(?:\s+(?!#)${YAML_WORD})*`,
      YAML_STRING,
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

function readMembers(cursor, path, close, listItemLine) {
  let position = 0;
  for (let token = nextToken(cursor); token && token.text !== close; token = nextToken(cursor)) {
    if (token.text === ",") continue;
    if (close === "}") {
      readValue(cursor, [...path, ...readKey(cursor, token)], listItemLine);
      continue;
    }
    cursor.at -= 1;
    readValue(cursor, [...path, position], listItemLine ?? token.line);
    position += 1;
  }
}

function readValue(cursor, path, listItemLine) {
  const token = nextToken(cursor);
  if (!token) return;
  if (token.text === "[") readMembers(cursor, path, "]", listItemLine);
  else if (token.text === "{") readMembers(cursor, path, "}", listItemLine);
  else cursor.entries.push({ path, value: unquote(token.text), line: token.line, listItemLine });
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

const YAML_BLOCK_SCALAR_RE = /^[|>][-+\d]*(?:\s+#.*)?$/u;
const FLOW_DEPTH_STEPS = new Map([
  ["[", 1],
  ["{", 1],
  ["]", -1],
  ["}", -1],
]);

const countNewlines = (text) => text.split(NEWLINE).length - 1;

function endOfLine(text, from) {
  const newline = text.indexOf(NEWLINE, from);
  return newline < 0 ? text.length : newline + 1;
}

function endOfToken(text, from) {
  const tokens = new RegExp(SYNTAXES.yaml.tokens);
  tokens.lastIndex = from;
  let depth = 0;
  for (const { 0: token, index } of text.matchAll(tokens)) {
    depth += FLOW_DEPTH_STEPS.get(token) ?? 0;
    if (depth === 0) return index + token.length;
  }
  return text.length;
}

function endOfBlockScalar(text, from, parentIndent) {
  let end = from;
  while (end < text.length) {
    const next = endOfLine(text, end);
    const indent = text.slice(end, next).search(/\S/u);
    if (indent >= 0 && indent <= parentIndent) break;
    end = next;
  }
  return end;
}

function readYamlValue(text, { path, value, from, line, parentIndent }) {
  const nextLine = endOfLine(text, from);
  if (/^[[{"']/u.test(value)) {
    const end = endOfToken(text, from);
    const entries = readFlowEntries(text.slice(from, end), SYNTAXES.yaml, { path, line });
    return { entries, end: endOfLine(text, end) };
  }
  if (YAML_BLOCK_SCALAR_RE.test(value)) {
    const end = endOfBlockScalar(text, nextLine, parentIndent);
    return { entries: [{ path, value: text.slice(nextLine, end).trim(), line }], end };
  }
  const entries = YAML_PLAIN_RE.test(value)
    ? [{ path, value: stripTrailingComment(value).trimEnd(), line }]
    : readFlowEntries(` ${value}`, SYNTAXES.yaml, { path, line });
  return { entries, end: nextLine };
}

function readYamlEntries(text) {
  const found = [];
  let frames = [];
  let line = 1;
  for (let at = 0, end = 0; at < text.length; at = end) {
    end = endOfLine(text, at);
    const rawLine = text.slice(at, end).trimEnd();
    if (!/^\s*(?:#|$)/u.test(rawLine)) {
      const read = readYamlLine(rawLine, line, frames);
      frames = read.frames;
      const { entries, end: endOfValue } = readYamlValue(text, {
        path: frames.map(({ name }) => name),
        value: read.value,
        from: at + rawLine.length - read.value.length,
        line,
        parentIndent: frames.at(-1)?.indent ?? -1,
      });
      const itemLine = frames.find(({ isItem }) => isItem)?.name;
      for (const entry of entries) {
        found.push({ ...entry, elementLine: itemLine ?? entry.listItemLine ?? entry.line });
      }
      end = endOfValue;
    }
    line += countNewlines(text.slice(at, end));
  }
  return found;
}

const XML_LIST_RES = [
  /<(?<name>\w+)(?:\s(?:"[^"<]*"|'[^'<]*'|[^<>"'])*)?>(?<list>[^<]*)/dgu,
  /\b(?<name>NoWarn)\s*=\s*(?<quote>["'])(?<list>[^<]*?)\k<quote>/dgiu,
  /<(?<name>Rule)\b(?=[^<>]*\sAction\s*=\s*["'](?:None|Hidden)["'])[^<>]*?\sId\s*=\s*["'](?<list>[^<"']*)/dgiu,
];

const MSBUILD_WORD_RE = /\$\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[^\s;,]+/gu;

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

const GOLANGCI = "golangci-lint config";
const golangciRuleOf = ({ path: keys }) => keys.slice(0, 4).join("\0");

function readGolangciRule(members) {
  const { linters = [], conditions = [] } = Object.groupBy(members, ({ path: keys }) =>
    keys[4] === "linters" ? "linters" : "conditions",
  );
  const scope = conditions
    .map(({ path: keys, value }) => `${keys[4]} ${value}`)
    .toSorted()
    .join(", ");
  return { scope: scope || EVERY_FILE, first: members[0], isUnnamed: linters.length === 0 };
}

const readGolangciRules = (entries) =>
  new Map(
    [...Map.groupBy(entries, golangciRuleOf)].map(([place, members]) => [
      place,
      readGolangciRule(members),
    ]),
  );

function selectGolangciRule(entry, rules) {
  const { scope, first, isUnnamed } = rules.get(golangciRuleOf(entry));
  if (entry.path[4] === "linters") return [{ tool: GOLANGCI, rule: entry.value, scope }];
  return isUnnamed && entry === first ? [{ tool: GOLANGCI, rule: EVERY_RULE, scope }] : [];
}

function selectGolangci(entry, rules) {
  const { path: keys, value } = entry;
  const [root, section, setting] = keys;
  const excludePath = (scope) => [{ tool: "golangci-lint", rule: PATH_EXCLUDE, scope }];
  if (root === "run" && section === "tests" && value === "false") {
    return excludePath("every test file");
  }
  if (root === "linters" && section === "disable") {
    return [{ tool: GOLANGCI, rule: value, scope: EVERY_FILE }];
  }
  if (!/^(?:linters|formatters)$/u.test(root) || section !== "exclusions") return [];
  switch (setting) {
    case "rules":
      return selectGolangciRule(entry, rules);
    case "presets":
      return [{ tool: GOLANGCI, rule: `the preset ${value}` }];
    case "generated":
      return value === "lax" ? [{ tool: GOLANGCI, rule: "generated: lax" }] : [];
    case "paths":
      return excludePath(value);
    case "paths-except":
      return excludePath(`all but ${value}`);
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
const NOT_AS_ERROR_RE = /^WarningsNotAsErrors$/iu;
const STANDARD_MSBUILD_FILES = ["Directory.Build.props", "Directory.Build.targets"].map((name) =>
  path.resolve(import.meta.dirname, "../../dotnet-analysis", name),
);
let warningsLeftByStandard;

function isLeftByStandard(warning) {
  warningsLeftByStandard ??= new Set(
    STANDARD_MSBUILD_FILES.flatMap((file) => readXmlEntries(readFileSync(file, "utf8")))
      .filter(({ path: [name] }) => NOT_AS_ERROR_RE.test(name))
      .map(({ value }) => value),
  );
  return warningsLeftByStandard.has(warning);
}

const EVERY_ANALYZER_OFF_RE =
  /^(?:RunAnalyzers(?:DuringBuild)?=(?:false|off|no|!true)|WarningLevel=0)$/iu;
const ANALYZER_SET_OFF_RE =
  /^(?:(?:EnableNETAnalyzers|EnforceCodeStyleInBuild|EnableStandardsAnalyzers)=(?:false|off|no|!true)|AnalysisMode\w*=none|AnalysisLevel\w*=(?:[\w.]+-)?none)$/iu;

function selectMsbuild({ path: [name], value }) {
  if (value.startsWith("$(")) return [];
  if (NO_WARN_RE.test(name)) return [{ tool: "NoWarn", rule: value }];
  if (NOT_AS_ERROR_RE.test(name)) {
    return isLeftByStandard(value) ? [] : [{ tool: "WarningsNotAsErrors", rule: value }];
  }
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
  {
    name: /^\.golangci\.ya?ml$/u,
    syntax: "yaml",
    readContext: readGolangciRules,
    select: selectGolangci,
  },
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

const onOneLine = (text) => text.replace(/\s+/gu, " ");
const ruleKeyOf = ({ tool, rule }) => `${tool}\0${rule}`;

function findReason({ lines, linesByRule, syntax }, { tool, rule, line, elementLine = line }) {
  const ownText = lines[line - 1].comments.join(" ");
  if (READERS[syntax] !== readListEntries && isReason(ownText)) return { text: ownText, line };
  const groupLines = linesByRule.get(ruleKeyOf({ tool, rule }));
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
  const { syntax, select, readContext = (settings) => settings } = config;
  const lines = lexLines(content, syntax);
  const settings = READERS[syntax](content);
  const context = readContext(settings);
  const entries = settings.flatMap((setting) =>
    select(setting, context).map(({ tool, rule, scope = "", mustNameRule = false }) => ({
      tool,
      rule: onOneLine(nameOneRule(rule)),
      scope: onOneLine(scope),
      mustNameRule,
      line: setting.line,
      elementLine: setting.elementLine,
    })),
  );
  const linesByRule = new Map(
    [...Map.groupBy(entries, ruleKeyOf)].map(([key, group]) => [
      key,
      new Set(group.map(({ line }) => line)),
    ]),
  );
  return entries.map((entry) => {
    const mustNameRule = entry.mustNameRule || entry.rule === "";
    const reason = mustNameRule ? null : findReason({ lines, linesByRule, syntax }, entry);
    return { ...entry, reason, mustNameRule, isExplained: reason !== null, isConfig: true };
  });
}
