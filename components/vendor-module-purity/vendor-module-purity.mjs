// @ts-check
import { posix } from "node:path";

const FROM_SPEC_PATTERN = /\b(?:import|export)\b[^;]*?\bfrom\s*@S(\d+)@/g;
const SIDE_EFFECT_SPEC_PATTERN = /(?<!\.)\bimport\s*@S(\d+)@/g;
const COMPUTED_LITERAL_ACCESS_PATTERN = /\[\s*@S(\d+)@\s*\]/g;
const COMPUTED_TEMPLATE_START_PATTERN = /\[\s*`@T@/g;
const LINE_TERMINATOR_PATTERN = /[\n\r\u2028\u2029]/;
const UNICODE_ESCAPE_PATTERN = /\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g;
const FORBIDDEN_DYNAMIC_PATTERN =
  /\bimport\s*\(|\b(?:require|eval|Function)\b|\.\s*constructor\b|\bconstructor\s*[:=,}\])]/;
const FORBIDDEN_GLOBALS_PATTERN =
  /\b(?:process|fetch|WebSocket|XMLHttpRequest|child_process|globalThis|global|self)\b/;
const NON_MEMBER_ARRAY_KEYWORDS = new Set([
  "return",
  "throw",
  "yield",
  "await",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "new",
  "case",
  "else",
  "export",
  "default",
]);
const FORBIDDEN_COMPUTED_PROPS = new Set([
  "constructor",
  "__proto__",
  "require",
  "eval",
  "Function",
  "process",
  "fetch",
  "WebSocket",
  "XMLHttpRequest",
  "child_process",
  "globalThis",
  "global",
  "self",
]);
const REGEX_PREV_CHAR = /[([{:;,=!?&|~^+\-*%<>]/;
const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "throw",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "new",
  "else",
  "do",
  "yield",
  "await",
  "break",
  "continue",
  "debugger",
]);
const IDENT_CHAR_PATTERN = /[\w$]/;
const BUNDLE_ROOT_PREFIX = "/__bundle_root__/";
const BUNDLE_ROOT_URL = new URL(`file://${BUNDLE_ROOT_PREFIX}`);
const FORBIDDEN_SPEC_CHARS = /[\\?#\0]/;
const ENCODED_SEPARATOR_PATTERN = /%(?:2f|5c)/i;

/** @typedef {{ source: string, out: { stripped: string, skeleton: string }, literals: string[], tplBraces: number[] }} ScanState */
/** @typedef {{ prevNonWs: string, prevTwoNonWs: string, prevIdent: string, prevIdentIsMember: boolean, sawNewline: boolean, regexAfterClose: boolean, regexAfterKeyword: boolean, regexAfterNewline: boolean }} TokenContext */

/**
 * @param {string} source
 * @param {number} start
 * @param {string} quote
 */
function scanQuotedLiteral(source, start, quote) {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += source[i + 1] === "\r" && source[i + 2] === "\n" ? 3 : 2;
    } else if (source[i] === quote) return i + 1;
    else if (LINE_TERMINATOR_PATTERN.test(source[i])) return i;
    else i += 1;
  }
  return source.length;
}

const SIMPLE_ESCAPES = Object.freeze({
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  0: "\0",
});

/**
 * @param {string} raw
 */
function decodeJsStringContent(raw) {
  return raw.replace(
    /\\(?:\r\n|[\n\r\u2028\u2029]|u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g,
    (match) => {
      const body = match.slice(1);
      if (/^(?:\r\n|[\n\r\u2028\u2029])$/.test(body)) return "";
      if (body.startsWith("u{")) {
        const cp = Number.parseInt(body.slice(2, -1), 16);
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd";
      }
      if (body.startsWith("u") || body.startsWith("x")) {
        return String.fromCharCode(Number.parseInt(body.slice(1), 16));
      }
      return Object.hasOwn(SIMPLE_ESCAPES, body)
        ? SIMPLE_ESCAPES[/** @type {keyof typeof SIMPLE_ESCAPES} */ (body)]
        : body;
    },
  );
}

/**
 * @param {string} source
 * @param {number} start
 */
function scanRegexLiteral(source, start) {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") i += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return i + 1;
    else if (LINE_TERMINATOR_PATTERN.test(ch)) return i;
    i += 1;
  }
  return source.length;
}

/**
 * @param {ScanState} state
 * @param {string} stripped
 */
function emit(state, stripped, skeleton = stripped) {
  state.out.stripped += stripped;
  state.out.skeleton += skeleton;
}

/**
 * @param {ScanState} state
 * @param {number} start
 * @returns {{ nextIndex: number, prevChar: string }}
 */
function scanTemplateSegment(state, start) {
  const { source, tplBraces } = state;
  let i = start;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
    } else if (source[i] === "`") {
      tplBraces.pop();
      emit(state, source.slice(start, i + 1), "@T@`");
      return { nextIndex: i + 1, prevChar: "`" };
    } else if (source[i] === "$" && source[i + 1] === "{") {
      emit(state, source.slice(start, i + 2), "@T@${");
      return { nextIndex: i + 2, prevChar: "{" };
    } else {
      i += 1;
    }
  }
  emit(state, source.slice(start), "@T@");
  return { nextIndex: source.length, prevChar: "`" };
}

/**
 * @param {string} source
 * @param {number} start
 */
function findCommentEnd(source, start) {
  if (source.startsWith("//", start)) {
    const rest = source.slice(start + 2);
    const offset = rest.search(LINE_TERMINATOR_PATTERN);
    return offset === -1 ? source.length : start + 2 + offset;
  }
  if (source.startsWith("/*", start)) {
    const end = source.indexOf("*/", start + 2);
    return end === -1 ? source.length : end + 2;
  }
  return null;
}

/**
 * @param {TokenContext} ctx
 */
function canStartRegex(ctx) {
  const {
    prevNonWs,
    prevTwoNonWs,
    prevIdent,
    prevIdentIsMember,
    sawNewline,
    regexAfterClose,
    regexAfterKeyword,
    regexAfterNewline,
  } = ctx;
  if (prevNonWs === "") return true;
  if (regexAfterNewline && sawNewline) return true;
  if (
    regexAfterKeyword &&
    !prevIdentIsMember &&
    prevIdent !== "" &&
    REGEX_PREV_KEYWORDS.has(prevIdent)
  ) {
    return true;
  }
  if (regexAfterClose && (prevNonWs === "}" || prevNonWs === ")")) return true;
  if (prevTwoNonWs === "++" || prevTwoNonWs === "--") return false;
  return REGEX_PREV_CHAR.test(prevNonWs);
}

/**
 * @param {ScanState} state
 * @param {number} i
 * @param {TokenContext} ctx
 */
function scanCodeToken(state, i, ctx) {
  const { source, literals, tplBraces } = state;
  const { prevNonWs, prevTwoNonWs, prevIdent, prevIdentIsMember, sawNewline } = ctx;
  const commentEnd = findCommentEnd(source, i);
  if (commentEnd !== null) {
    const hasNewline = LINE_TERMINATOR_PATTERN.test(source.slice(i, commentEnd));
    emit(state, hasNewline ? "\n" : " ");
    return {
      nextIndex: commentEnd,
      prevNonWs,
      prevTwoNonWs,
      prevIdent,
      prevIdentIsMember,
      sawNewline: sawNewline || hasNewline,
    };
  }
  const ch = source[i];
  if (ch === "'" || ch === '"') {
    const end = scanQuotedLiteral(source, i, ch);
    const raw = source.slice(i, end);
    const idx = literals.length;
    const contentEnd = raw.endsWith(ch) && raw.length > 1 ? -1 : raw.length;
    literals.push(decodeJsStringContent(raw.slice(1, contentEnd)));
    emit(state, raw, `@S${idx}@`);
    return {
      nextIndex: end,
      prevNonWs: ch,
      prevTwoNonWs: `${prevNonWs}${ch}`,
      prevIdent: "",
      prevIdentIsMember: false,
      sawNewline: false,
    };
  }
  if (ch === "`") {
    emit(state, ch);
    tplBraces.push(0);
    const seg = scanTemplateSegment(state, i + 1);
    return {
      nextIndex: seg.nextIndex,
      prevNonWs: seg.prevChar,
      prevTwoNonWs: seg.prevChar,
      prevIdent: "",
      prevIdentIsMember: false,
      sawNewline: false,
    };
  }
  if (ch === "/" && canStartRegex(ctx)) {
    const end = scanRegexLiteral(source, i);
    emit(state, source.slice(i, end), "/re/");
    return {
      nextIndex: end,
      prevNonWs: "/",
      prevTwoNonWs: "/",
      prevIdent: "",
      prevIdentIsMember: false,
      sawNewline: false,
    };
  }
  return null;
}

/**
 * @param {ScanState} state
 * @param {number} i
 * @param {string} ch
 */
function stepTemplateBrace(state, i, ch) {
  const { tplBraces } = state;
  if (tplBraces.length === 0) {
    return null;
  }
  const top = tplBraces.length - 1;
  if (ch === "{") {
    tplBraces[top] += 1;
  } else if (ch === "}" && tplBraces[top] > 0) {
    tplBraces[top] -= 1;
  } else if (ch === "}") {
    return scanTemplateSegment(state, i + 1);
  }
  return null;
}

/**
 * @param {string} ch
 * @param {{ prevNonWs: string, prevTwoNonWs: string, prevIdent: string, prevIdentIsMember: boolean, sawNewline: boolean, inIdent: boolean }} cursor
 */
function advancePlainChar(ch, cursor) {
  if (IDENT_CHAR_PATTERN.test(ch)) {
    if (cursor.inIdent) {
      cursor.prevIdent = `${cursor.prevIdent}${ch}`;
    } else {
      cursor.prevIdent = ch;
      cursor.prevIdentIsMember = cursor.prevNonWs === ".";
    }
    cursor.inIdent = true;
    cursor.sawNewline = false;
    cursor.prevTwoNonWs = `${cursor.prevNonWs}${ch}`;
    cursor.prevNonWs = ch;
    return;
  }
  cursor.inIdent = false;
  if (/\s/.test(ch)) {
    if (LINE_TERMINATOR_PATTERN.test(ch)) cursor.sawNewline = true;
    return;
  }
  cursor.prevIdent = "";
  cursor.prevIdentIsMember = false;
  cursor.sawNewline = false;
  cursor.prevTwoNonWs = `${cursor.prevNonWs}${ch}`;
  cursor.prevNonWs = ch;
}

/**
 * @param {string} source
 * @param {{ regexAfterClose?: boolean, regexAfterKeyword?: boolean, regexAfterNewline?: boolean }} [options]
 */
export function scanJsModule(source, options = {}) {
  const regexAfterClose = Boolean(options.regexAfterClose);
  const regexAfterKeyword = options.regexAfterKeyword ?? true;
  const regexAfterNewline = Boolean(options.regexAfterNewline);
  /** @type {ScanState} */
  const state = {
    source,
    out: { stripped: "", skeleton: "" },
    literals: [],
    tplBraces: [],
  };
  const cursor = {
    prevNonWs: "",
    prevTwoNonWs: "",
    prevIdent: "",
    prevIdentIsMember: false,
    sawNewline: false,
    inIdent: false,
  };
  let startIndex = 0;
  if (source.startsWith("#!")) {
    const offset = source.search(LINE_TERMINATOR_PATTERN);
    startIndex = offset === -1 ? source.length : offset;
    emit(state, " ");
  }
  for (let i = startIndex; i < source.length; ) {
    const special = scanCodeToken(state, i, {
      ...cursor,
      regexAfterClose,
      regexAfterKeyword,
      regexAfterNewline,
    });
    if (special !== null) {
      i = special.nextIndex;
      cursor.prevNonWs = special.prevNonWs;
      cursor.prevTwoNonWs = special.prevTwoNonWs;
      cursor.prevIdent = special.prevIdent;
      cursor.prevIdentIsMember = special.prevIdentIsMember;
      cursor.sawNewline = special.sawNewline;
      cursor.inIdent = false;
      continue;
    }
    const ch = source[i];
    emit(state, ch);
    const tplResume = stepTemplateBrace(state, i, ch);
    if (tplResume !== null) {
      i = tplResume.nextIndex;
      cursor.prevNonWs = tplResume.prevChar;
      cursor.prevTwoNonWs = tplResume.prevChar;
      cursor.prevIdent = "";
      cursor.prevIdentIsMember = false;
      cursor.sawNewline = false;
      cursor.inIdent = false;
      continue;
    }
    advancePlainChar(ch, cursor);
    i += 1;
  }
  return { ...state.out, literals: state.literals };
}

/**
 * @param {string} fileName
 * @param {string} spec
 */
function validateRelativeSpecifier(fileName, spec) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) {
    throw new Error(`${fileName}: non-relative import "${spec}" is forbidden`);
  }
  if (FORBIDDEN_SPEC_CHARS.test(spec) || ENCODED_SEPARATOR_PATTERN.test(spec)) {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
  const moduleUrl = new URL(fileName.replace(/^\/+/, ""), BUNDLE_ROOT_URL);
  /** @type {URL} */
  let resolved;
  try {
    resolved = new URL(spec, moduleUrl);
  } catch {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
  if (resolved.protocol !== "file:" || !resolved.pathname.startsWith(BUNDLE_ROOT_PREFIX)) {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(resolved.pathname);
  } catch {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
  const normalized = posix.normalize(decodedPath);
  if (!normalized.startsWith(BUNDLE_ROOT_PREFIX)) {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
}

/**
 * @param {string} text
 */
function decodeUnicodeIdentifierEscapes(text) {
  return text.replace(UNICODE_ESCAPE_PATTERN, (_match, braced, fourHex) => {
    const cp = Number.parseInt(braced ?? fourHex, 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : "\ufffd";
  });
}

/**
 * @param {string} skeleton
 * @param {number} bracketIndex
 */
function isMemberBracket(skeleton, bracketIndex) {
  let i = bracketIndex - 1;
  while (i >= 0 && /\s/.test(skeleton[i])) i -= 1;
  if (i < 0) return false;
  const ch = skeleton[i];
  if (ch === ")" || ch === "]" || ch === "`" || ch === "@") return true;
  if (!IDENT_CHAR_PATTERN.test(ch)) return false;
  let start = i;
  while (start > 0 && IDENT_CHAR_PATTERN.test(skeleton[start - 1])) start -= 1;
  return !NON_MEMBER_ARRAY_KEYWORDS.has(skeleton.slice(start, i + 1));
}

/**
 * @param {string} fileName
 * @param {{ stripped: string, skeleton: string, literals: string[] }} scanned
 */
function assertScanPure(fileName, scanned) {
  const { stripped, literals } = scanned;
  const skeleton = decodeUnicodeIdentifierEscapes(scanned.skeleton);
  if (/["']node:[^"']+["']/.test(stripped)) {
    throw new Error(`${fileName}: forbidden node:* builtin import`);
  }
  for (const pattern of [FROM_SPEC_PATTERN, SIDE_EFFECT_SPEC_PATTERN]) {
    pattern.lastIndex = 0;
    for (const match of skeleton.matchAll(pattern)) {
      validateRelativeSpecifier(fileName, literals[Number(match[1])] ?? "");
    }
  }
  if (FORBIDDEN_DYNAMIC_PATTERN.test(skeleton)) {
    throw new Error(`${fileName}: forbidden dynamic import/require/eval`);
  }
  if (FORBIDDEN_GLOBALS_PATTERN.test(skeleton)) {
    throw new Error(`${fileName}: forbidden host global reference`);
  }
  if (/\\u/.test(scanned.skeleton)) {
    throw new Error(`${fileName}: forbidden unicode identifier escape`);
  }
  COMPUTED_LITERAL_ACCESS_PATTERN.lastIndex = 0;
  for (const match of skeleton.matchAll(COMPUTED_LITERAL_ACCESS_PATTERN)) {
    const prop = literals[Number(match[1])] ?? "";
    if (FORBIDDEN_COMPUTED_PROPS.has(prop)) {
      throw new Error(`${fileName}: forbidden computed access "${prop}"`);
    }
  }
  COMPUTED_TEMPLATE_START_PATTERN.lastIndex = 0;
  for (const match of skeleton.matchAll(COMPUTED_TEMPLATE_START_PATTERN)) {
    if (isMemberBracket(skeleton, match.index)) {
      throw new Error(`${fileName}: forbidden template-keyed computed access`);
    }
  }
}

/**
 * @param {string} fileName
 * @param {string} sourceText
 */
export function assertPureVendorModule(fileName, sourceText) {
  assertScanPure(
    fileName,
    scanJsModule(sourceText, {
      regexAfterClose: false,
      regexAfterKeyword: false,
      regexAfterNewline: false,
    }),
  );
  assertScanPure(
    fileName,
    scanJsModule(sourceText, {
      regexAfterClose: true,
      regexAfterKeyword: true,
      regexAfterNewline: true,
    }),
  );
}
