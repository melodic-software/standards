import { readFileSync } from "node:fs";
import path from "node:path";

import { isSwitchedOff, nameOneRule, WHOLE_FILE } from "./suppression-directives.mjs";
import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";
import { hasCategoryAndReason } from "./suppression-scanner.mjs";
import { stripTrailingComment } from "./trailing-comments.mjs";

const ANY_ITEM = "*";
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
const YAML_KEY_RE = /^("[^"]*"|'[^']*'|[^\s"'#[\]{},][^#]*?)\s*:(?=\s|$)\s*/u;

function readYamlLine(rawLine, frames) {
  let indent = rawLine.search(/\S|$/u);
  let rest = rawLine.slice(indent);
  let enclosing = enclosingFrames(frames, indent, YAML_ITEM_RE.test(rest));
  for (let item = YAML_ITEM_RE.exec(rest); item; item = YAML_ITEM_RE.exec(rest)) {
    enclosing = [...enclosing, { indent, name: ANY_ITEM, isItem: true }];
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
    const line = readYamlLine(rawLine, frames);
    frames = line.frames;
    const path = frames.map(({ name }) => name);
    return readFlowEntries(` ${line.value}`, SYNTAXES.yaml, { path, line: index + 1 });
  });
}

const NO_WARN_RE =
  /<(?:NoWarn|MSBuildWarningsAsMessages)\b[^>]*>(?<text>[^<]*)<|\bNoWarn\s*=\s*"(?<attribute>[^"]*)"/giu;

function readNoWarnEntries(text) {
  const code = lexLines(text, "xml")
    .map(({ uncommented }) => uncommented)
    .join(NEWLINE);
  return [...code.matchAll(NO_WARN_RE)].flatMap((match) => {
    const list = match.groups.text ?? match.groups.attribute;
    const listStart = match.index + match[0].lastIndexOf(list);
    return [...list.matchAll(/\$\([^)]*\)|[^\s;,]+/gu)]
      .filter(([value]) => !value.startsWith("$("))
      .map(({ 0: value, index }) => ({
        path: [],
        value,
        line: code.slice(0, listStart + index).split(NEWLINE).length,
      }));
  });
}

const READERS = {
  js: (text) => readFlowEntries(text, SYNTAXES.js),
  toml: readTomlEntries,
  xml: readNoWarnEntries,
  yaml: readYamlEntries,
  list: (text) =>
    text.split(/\r?\n/u).flatMap((rawLine, index) => {
      const value = rawLine.trim();
      return value === "" || value.startsWith("#") ? [] : [{ path: [], value, line: index + 1 }];
    }),
};

const PATH_EXCLUDE = "excluded paths";
const EVERY_RULE = "all";

function selectZizmor({ path: [root, rule, setting], value }) {
  if (root !== "rules") return [];
  const tool = "zizmor config";
  if (setting === "disable" && value === "true") return [{ tool, rule, scope: "every workflow" }];
  if (setting !== "ignore") return [];
  return [{ tool, rule, scope: /:\d/u.test(value) ? "" : WHOLE_FILE }];
}

const scopeOfPattern = (pattern) => (/[!*?[{]/u.test(pattern) ? pattern : "");

function selectRuff({ path: keys, value }) {
  const [setting, pattern] = keys[0] === "lint" ? keys.slice(1) : keys;
  if (/^(?:extend-)?per-file-ignores$/u.test(setting)) {
    return [{ tool: "ruff per-file-ignores", rule: value, scope: scopeOfPattern(pattern) }];
  }
  if (/^(?:extend-)?ignore$/u.test(setting)) return [{ tool: "ruff ignore", rule: value }];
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

function selectGitleaks({ value }) {
  const fingerprint = stripTrailingComment(value).trimEnd();
  return [{ tool: "gitleaks", rule: fingerprint.split(":").at(-2) ?? "" }];
}

function selectShellcheck({ value }) {
  const [, rules = ""] = /^disable\s*=\s*([^#]*)/u.exec(value) ?? [];
  return rules
    .split(/[\s,"']+/u)
    .filter(Boolean)
    .map((rule) => ({ tool: "shellcheckrc", rule }));
}

const ANALYZER_OFF_RE =
  /^dotnet_(?:diagnostic\.(?<rule>[^.\s]+)|analyzer_diagnostic(?:\.(?<category>category-[^.\s]+))?)\.severity\s*=\s*(?:none|silent)\b/iu;

function selectAnalyzerConfig({ value }) {
  const { groups } = ANALYZER_OFF_RE.exec(value) ?? {};
  if (!groups) return [];
  return [{ tool: "analyzer config", rule: groups.rule ?? groups.category ?? EVERY_RULE }];
}

const CONFIGS = [
  { name: /^\.editorconfig$|\.globalconfig$/u, syntax: "list", select: selectAnalyzerConfig },
  {
    name: /\.(?:csproj|fsproj|vbproj|props|targets)$/u,
    syntax: "xml",
    select: ({ value }) => [{ tool: "NoWarn", rule: value }],
  },
  { name: /^\.?shellcheckrc$/u, syntax: "list", select: selectShellcheck },
  { name: /^zizmor\.ya?ml$/u, syntax: "yaml", select: selectZizmor },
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

function findReason({ lines, entries, syntax }, { tool, rule, line }) {
  const ownText = lines[line - 1].comments.join(" ");
  if (syntax !== "list" && isReason(ownText)) return { text: ownText, line };
  const isSameRule = (entry) => entry.tool === tool && entry.rule === rule;
  const groupLines = new Set(entries.filter(isSameRule).map((entry) => entry.line));
  let first = line;
  while (groupLines.has(first - 1)) first -= 1;
  const text = commentRunAbove(lines, first - 1);
  return isReason(text) ? { text, line: first - 1 } : null;
}

export function scanConfigSuppressions(filePath, content) {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const config = CONFIGS.find(({ name }) => name.test(fileName));
  if (!config) return [];
  const { syntax, select } = config;
  const lines = lexLines(content, syntax);
  const settings = READERS[syntax](content);
  const entries = settings.flatMap((setting) =>
    select(setting, settings).map(({ tool, rule, scope = "" }) => ({
      tool,
      rule: nameOneRule(rule),
      scope,
      line: setting.line,
    })),
  );
  return entries.map((entry) => {
    const mustNameRule = entry.rule === "";
    const reason = mustNameRule ? null : findReason({ lines, entries, syntax }, entry);
    return { ...entry, reason, mustNameRule, isExplained: reason !== null, isConfig: true };
  });
}
