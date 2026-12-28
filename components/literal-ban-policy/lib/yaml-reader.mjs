import { SourceText, SourceTextBuilder } from "./source-text.mjs";

const PLAIN_COMMENT_RE = /[ \t]#/u;
const BLOCK_HEADER_RE = /(?<style>[|>])(?:[-+]?(?<indent>[1-9])?[-+]?)(?=[ \t]|$)/uy;
const PROPERTY_RE = /[&!][^ \t]*/uy;
const FLOW_PROPERTY_RE = /[&!*][^ \t,[\]{}]*/uy;
const BLANKS_RE = /[ \t]*/uy;
const DOCUMENT_MARK_RE = /^(?:---|\.\.\.)(?=[ \t]|$)/u;
const DOUBLE_QUOTED_RE = /[^"\\]*/uy;
const SINGLE_QUOTED_RE = /[^']*/uy;
const CODE_POINT_RE = /x[\da-f]{2}|u[\da-f]{4}|U[\da-f]{8}/iuy;
const MAX_CODE_POINT = 0x10ffff;
const ESCAPED_CHARACTERS = {
  0: "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
};

const isBlank = (line) => line.trim() === "";
const isBlankOrEnd = (character) =>
  character === undefined || character === " " || character === "\t";
const isIndented = (line) => line.startsWith(" ") || line.startsWith("\t");

function indentOf(line) {
  let indent = 0;
  while (line[indent] === " ") indent += 1;
  return indent;
}

function endOfMatch(regex, text, at) {
  regex.lastIndex = at;
  return regex.test(text) ? regex.lastIndex : at;
}

const skipBlanks = (line, at) => endOfMatch(BLANKS_RE, line, at);
const isColon = (line, at) => line[at] === ":" && isBlankOrEnd(line[at + 1]);

function findPlainKeyEnd(line, start) {
  if ("\"'[]{}#|>@`%,?*".includes(line[start])) return -1;
  for (let at = start; at < line.length; at += 1) {
    if (isColon(line, at)) return at;
    if (line[at] === "#" && isBlankOrEnd(line[at - 1])) return -1;
  }
  return -1;
}

function findQuotedEnd(line, start) {
  const quote = line[start];
  let at = start + 1;
  while (at < line.length && line[at] !== quote) at += quote === '"' && line[at] === "\\" ? 2 : 1;
  return at;
}

function readKey(line, start) {
  if (line[start] !== '"' && line[start] !== "'") {
    const colon = findPlainKeyEnd(line, start);
    return colon === -1 ? null : { key: line.slice(start, colon).trimEnd(), end: colon + 1 };
  }
  const end = findQuotedEnd(line, start);
  const colon = skipBlanks(line, end + 1);
  return isColon(line, colon) ? { key: line.slice(start + 1, end), end: colon + 1 } : null;
}

function foldLines(built, lines, firstLine) {
  let previous;
  let breaks = 0;
  for (const [at, text] of lines.entries()) {
    if (text === "") {
      breaks += 1;
      continue;
    }
    const isKept = previous === undefined || isIndented(previous) || isIndented(text);
    const newlines = breaks + (isKept && previous !== undefined ? 1 : 0);
    if (previous !== undefined || breaks > 0) {
      built.add(newlines === 0 ? " " : "\n".repeat(newlines), firstLine + at - 1);
    }
    built.add(text, firstLine + at);
    previous = text;
    breaks = 0;
  }
}

class YamlReader {
  constructor(text) {
    this.lines = text.replace(/^\uFEFF/u, "").split(/\r?\n/u);
    this.row = 0;
    this.root = undefined;
    this.open = [];
    this.anchors = new Map();
    this.pendingAnchor = undefined;
  }

  read() {
    while (this.row < this.lines.length) {
      const line = this.lines[this.row];
      if (DOCUMENT_MARK_RE.test(line)) {
        if (this.root !== undefined) break;
        this.row += 1;
        continue;
      }
      const at = skipBlanks(line, 0);
      if (at === line.length || line[at] === "#") this.row += 1;
      else this.readLine(line);
    }
    return this.root;
  }

  readLine(line) {
    let at = indentOf(line);
    while (line[at] === "-" && isBlankOrEnd(line[at + 1])) {
      this.openItem(at);
      at = skipBlanks(line, at + 1);
    }
    const keyAt = skipBlanks(line, endOfMatch(PROPERTY_RE, line, at));
    const found = at < line.length ? readKey(line, keyAt) : null;
    if (found) this.openKey(at, found.key);
    this.readValue(found ? found.end : at);
  }

  closeBlocks(indent) {
    while (this.open.at(-1)?.indent > indent) this.open.pop();
  }

  openItem(indent) {
    this.closeBlocks(indent);
    const top = this.open.at(-1);
    if (top?.indent === indent && Array.isArray(top.node)) {
      this.pendingAnchor = undefined;
      top.node.push(null);
      return;
    }
    const node = [null];
    this.assign(node);
    this.open.push({ indent, node });
  }

  openKey(indent, key) {
    this.closeBlocks(indent);
    if (this.open.at(-1)?.indent === indent && Array.isArray(this.open.at(-1).node)) {
      this.open.pop();
    }
    const top = this.open.at(-1);
    if (top?.indent === indent) {
      this.pendingAnchor = undefined;
      top.key = key;
      top.node.set(key, null);
      return;
    }
    const node = new Map([[key, null]]);
    this.assign(node);
    this.open.push({ indent, node, key });
  }

  assign(node) {
    if (this.pendingAnchor !== undefined) this.anchors.set(this.pendingAnchor, node);
    this.pendingAnchor = undefined;
    const top = this.open.at(-1);
    if (top === undefined) this.root ??= node;
    else if (Array.isArray(top.node)) top.node[top.node.length - 1] = node;
    else top.node.set(top.key, node);
  }

  readValue(start) {
    const line = this.lines[this.row];
    let at = skipBlanks(line, start);
    while (line[at] === "&" || line[at] === "!") {
      const end = endOfMatch(PROPERTY_RE, line, at);
      if (line[at] === "&") this.pendingAnchor = line.slice(at + 1, end);
      at = skipBlanks(line, end);
    }
    if (at >= line.length || line[at] === "#") {
      this.row += 1;
      return;
    }
    this.assign(this.readNode(line, at));
  }

  readNode(line, at) {
    BLOCK_HEADER_RE.lastIndex = at;
    const header = BLOCK_HEADER_RE.exec(line);
    if (header) return this.readBlockScalar(header.groups);
    if (line[at] === "*") {
      this.row += 1;
      return this.anchors.get(line.slice(at + 1, endOfMatch(/[^ \t]*/uy, line, at + 1))) ?? null;
    }
    if (line[at] === "{" || line[at] === "[") {
      this.readFlow(at);
      this.row += 1;
      return this.flowRoot;
    }
    if (line[at] !== '"' && line[at] !== "'") return this.readPlain(at);
    const built = new SourceTextBuilder();
    this.readQuoted(built, at);
    this.row += 1;
    return built.build();
  }

  parentIndent() {
    return this.open.at(-1)?.indent ?? -1;
  }

  countNestedLines(leastIndent) {
    let end = this.row;
    let last = this.row;
    for (; end < this.lines.length; end += 1) {
      if (isBlank(this.lines[end])) continue;
      if (indentOf(this.lines[end]) < leastIndent) break;
      last = end + 1;
    }
    return last - this.row;
  }

  findContentIndent(explicitIndent) {
    if (explicitIndent) return Math.max(this.parentIndent(), 0) + Number(explicitIndent);
    let row = this.row;
    while (row < this.lines.length && isBlank(this.lines[row])) row += 1;
    return Math.max(indentOf(this.lines[row] ?? ""), this.parentIndent() + 1);
  }

  readBlockScalar({ style, indent }) {
    this.row += 1;
    const contentIndent = this.findContentIndent(indent);
    const nested = this.lines.slice(this.row, this.row + this.countNestedLines(contentIndent));
    const texts = nested.map((line) => line.slice(Math.min(contentIndent, indentOf(line))));
    const firstLine = this.row + 1;
    this.row += nested.length;
    if (style === "|") return SourceText.fromLines(texts.join("\n"), firstLine);
    const built = new SourceTextBuilder();
    foldLines(built, texts, firstLine);
    return built.build();
  }

  readPlain(start) {
    const firstLine = this.row + 1;
    const texts = [];
    const end = this.row + 1;
    let line = this.lines[this.row].slice(start);
    this.row = end;
    const last = end + this.countNestedLines(this.parentIndent() + 1);
    let comment = line.search(PLAIN_COMMENT_RE);
    while (comment === -1 && this.row < last) {
      texts.push(line.trim());
      line = this.lines[this.row];
      this.row += 1;
      comment = line.trimStart().startsWith("#") ? 0 : line.search(PLAIN_COMMENT_RE);
    }
    texts.push((comment === -1 ? line : line.slice(0, comment)).trim());
    this.row = last;
    const built = new SourceTextBuilder();
    foldLines(built, texts, firstLine);
    return built.build();
  }

  readQuoted(built, start) {
    const quote = this.lines[this.row][start];
    const plain = quote === '"' ? DOUBLE_QUOTED_RE : SINGLE_QUOTED_RE;
    let at = start + 1;
    while (this.row < this.lines.length) {
      const line = this.lines[this.row];
      const end = endOfMatch(plain, line, at);
      if (end === line.length) {
        built.add(line.slice(at, end).trimEnd(), this.row + 1);
        at = this.foldQuotedLine(built, " ");
        continue;
      }
      built.add(line.slice(at, end), this.row + 1);
      if (line[end] === "\\") {
        at = this.readEscape(built, end + 1);
      } else if (quote === "'" && line[end + 1] === "'") {
        built.add("'", this.row + 1);
        at = end + 2;
      } else {
        return end + 1;
      }
    }
    return 0;
  }

  foldQuotedLine(built, joiner) {
    const line = this.row + 1;
    this.row += 1;
    const start = this.row;
    while (this.row < this.lines.length && isBlank(this.lines[this.row])) this.row += 1;
    built.add("\n".repeat(this.row - start) || joiner, line);
    return skipBlanks(this.lines[this.row] ?? "", 0);
  }

  readEscape(built, at) {
    const line = this.lines[this.row];
    if (at === line.length) return this.foldQuotedLine(built, "");
    const end = endOfMatch(CODE_POINT_RE, line, at);
    const codePoint = end === at ? 0 : Number.parseInt(line.slice(at + 1, end), 16);
    if (end > at && codePoint <= MAX_CODE_POINT) {
      built.add(String.fromCodePoint(codePoint), this.row + 1);
      return end;
    }
    built.add(ESCAPED_CHARACTERS[line[at]] ?? line[at], this.row + 1);
    return at + 1;
  }

  readFlow(start) {
    this.flowRoot = undefined;
    const frames = [];
    let at = start;
    while (this.row < this.lines.length) {
      const line = this.lines[this.row];
      at = skipBlanks(line, at);
      if (at >= line.length || (line[at] === "#" && isBlankOrEnd(line[at - 1]))) {
        this.row += 1;
        at = 0;
        continue;
      }
      at = this.readFlowToken(frames, line, at);
      if (frames.length === 0) return;
    }
    while (frames.length > 0) this.closeFlow(frames);
  }

  readFlowToken(frames, line, at) {
    const character = line[at];
    const frame = frames.at(-1);
    if (character === "{" || character === "[") {
      frames.push({ node: character === "{" ? new Map() : [] });
      return at + 1;
    }
    if (character === "}" || character === "]") {
      this.closeFlow(frames);
      return at + 1;
    }
    if (character === ",") {
      this.commitFlow(frame);
      return at + 1;
    }
    if (character === ":" && this.isFlowColon(frame, line, at)) {
      frame.key = this.takeFlowValue(frame)?.text ?? "";
      return at + 1;
    }
    if (frame.value instanceof SourceTextBuilder) return this.readFlowPlain(frame, line, at);
    if ("&!*".includes(character)) return this.readFlowProperty(frame, line, at);
    return this.readFlowScalar(frame, line, at);
  }

  isFlowColon({ value }, line, at) {
    return (
      value instanceof SourceText || isBlankOrEnd(line[at + 1]) || ",{}[]".includes(line[at + 1])
    );
  }

  takeFlowValue(frame) {
    const { value, anchor } = frame;
    const node = value instanceof SourceTextBuilder ? value.build() : value;
    if (anchor !== undefined && node !== undefined) this.anchors.set(anchor, node);
    Object.assign(frame, { value: undefined, anchor: undefined });
    return node;
  }

  commitFlow(frame) {
    const { node, key } = frame;
    const value = this.takeFlowValue(frame);
    frame.key = undefined;
    if (key === undefined) {
      if (Array.isArray(node) && value !== undefined) node.push(value);
      return;
    }
    if (Array.isArray(node)) node.push(new Map([[key, value ?? null]]));
    else node.set(key, value ?? null);
  }

  closeFlow(frames) {
    const frame = frames.pop();
    this.commitFlow(frame);
    const parent = frames.at(-1);
    if (parent) parent.value = frame.node;
    else this.flowRoot = frame.node;
  }

  readFlowProperty(frame, line, at) {
    const end = endOfMatch(FLOW_PROPERTY_RE, line, at);
    const name = line.slice(at + 1, end);
    if (line[at] === "&") frame.anchor = name;
    if (line[at] === "*") frame.value = this.anchors.get(name);
    return end;
  }

  readFlowScalar(frame, line, at) {
    const built = new SourceTextBuilder();
    if (line[at] === '"' || line[at] === "'") {
      const end = this.readQuoted(built, at);
      frame.value = built.build();
      return end;
    }
    frame.value = built;
    frame.plainRow = this.row;
    return this.readFlowPlain(frame, line, at);
  }

  readFlowPlain(frame, line, at) {
    let end = at + 1;
    while (end < line.length && !",[]{}".includes(line[end]) && !this.endsFlowPlain(line, end)) {
      end += 1;
    }
    if (this.row > frame.plainRow) {
      frame.value.add("\n".repeat(this.row - frame.plainRow - 1) || " ", this.row + 1);
    }
    frame.value.add(line.slice(at, end).trimEnd(), this.row + 1);
    frame.plainRow = this.row;
    return end;
  }

  endsFlowPlain(line, at) {
    if (line[at] === "#") return isBlankOrEnd(line[at - 1]);
    return line[at] === ":" && (isBlankOrEnd(line[at + 1]) || ",[]{}".includes(line[at + 1]));
  }
}

export const readYaml = (text) => new YamlReader(text).read();
