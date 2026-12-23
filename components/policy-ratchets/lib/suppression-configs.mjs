import { commentRunAbove, lexLines } from "./suppression-lexer.mjs";
import { hasCategoryAndReason } from "./suppression-scanner.mjs";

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
  for (let token = nextToken(cursor); token && token.text !== close; token = nextToken(cursor)) {
    if (token.text === ",") continue;
    if (close === "}") {
      readValue(cursor, [...path, ...readKey(cursor, token)]);
      continue;
    }
    cursor.at -= 1;
    readValue(cursor, [...path, ANY_ITEM]);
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

const READERS = {
  js: (text) => readFlowEntries(text, SYNTAXES.js),
  toml: readTomlEntries,
  yaml: readYamlEntries,
  list: (text) =>
    text.split(/\r?\n/u).flatMap((rawLine, index) => {
      const value = rawLine.trim();
      return value === "" || value.startsWith("#") ? [] : [{ path: [], value, line: index + 1 }];
    }),
};

const PATH_EXCLUDE = "excluded paths";

function selectZizmor({ path: [root, rule, setting], value }) {
  if (root !== "rules") return null;
  const isSuppression = setting === "ignore" || (setting === "disable" && value === "true");
  return isSuppression ? ["zizmor config", rule] : null;
}

function selectRuff({ path, value }) {
  const [setting] = path[0] === "lint" ? path.slice(1) : path;
  if (/^(?:extend-)?per-file-ignores$/u.test(setting)) return ["ruff per-file-ignores", value];
  if (/^(?:extend-)?ignore$/u.test(setting)) return ["ruff ignore", value];
  return /^(?:extend-)?exclude$/u.test(setting) ? ["ruff", PATH_EXCLUDE] : null;
}

function selectPyproject({ path: [root, tool, ...path], value }) {
  return root === "tool" && tool === "ruff" ? selectRuff({ path, value }) : null;
}

function selectBiome({ path, value }) {
  const tool = path[0] === "overrides" ? "biome override" : "biome config";
  if (/^(?:overrides\.\*\.)?linter\.enabled$/u.test(path.join("."))) {
    return value === "false" ? [tool, "linter"] : null;
  }
  const isIncluded = path.at(-2) === "includes" && /^(?:files|linter)$/u.test(path.at(-3));
  if (isIncluded) return value.startsWith("!") ? ["biome", PATH_EXCLUDE] : null;
  const rules = path.indexOf("rules");
  if (rules < 0 || value !== "off" || path.includes("options")) return null;
  const rule = path.slice(rules + 1).filter((name) => name !== "level");
  return [tool, rule.join("/")];
}

function selectMarkdownlint({ path, value }) {
  if (path.includes("ignores")) return ["markdownlint", PATH_EXCLUDE];
  const isRuleOff = path.at(-2) === "config" && value === "false";
  return isRuleOff ? ["markdownlint config", path.at(-1)] : null;
}

function selectMarkdownlintRules({ path, value }) {
  return path.length === 1 && value === "false" ? ["markdownlint config", path[0]] : null;
}

function selectGitleaks({ value }) {
  return ["gitleaks", value.split(":").at(-2) ?? ""];
}

const CONFIGS = [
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

function explainGroup(lines, entries, { tool, rule, line }) {
  const isSameRule = (entry) => entry.tool === tool && entry.rule === rule;
  const groupLines = new Set(entries.filter(isSameRule).map((entry) => entry.line));
  let first = line;
  while (groupLines.has(first - 1)) first -= 1;
  return `${lines[line - 1].comments.join(NEWLINE)}${NEWLINE}${commentRunAbove(lines, first - 1)}`;
}

export function scanConfigSuppressions(filePath, content) {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const config = CONFIGS.find(({ name }) => name.test(fileName));
  if (!config) return [];
  const lines = lexLines(content, config.syntax);
  const entries = READERS[config.syntax](content).flatMap((entry) => {
    const [tool, rule] = config.select(entry) ?? [];
    return tool ? [{ tool, rule, line: entry.line }] : [];
  });
  return entries.map((entry) => ({
    ...entry,
    isExplained: hasCategoryAndReason(explainGroup(lines, entries, entry)),
  }));
}
