// @ts-check
import { posix } from "node:path";

const FROM_SPEC_PATTERN = /\b(?:import|export)\b[^;]*?\bfrom\s*@S(\d+)@/g;
const SIDE_EFFECT_SPEC_PATTERN = /(?:^|[;\n{}])\s*import\s*@S(\d+)@/g;
const FORBIDDEN_DYNAMIC_PATTERN = /\bimport\s*\(|\brequire\s*\(|\b(?:eval|Function)\s*\(/;
const FORBIDDEN_GLOBALS_PATTERN = /\b(?:process|fetch|WebSocket|XMLHttpRequest|child_process)\b/;
const REGEX_PREV_CHAR = /[([{:;,=!?&|~^+\-*%<>}\n]/;

/** @typedef {{ source: string, out: { stripped: string, skeleton: string }, literals: string[], tplBraces: number[] }} ScanState */

/**
 * @param {string} source
 * @param {number} start
 * @param {string} quote
 */
function scanQuotedLiteral(source, start, quote) {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") i += 2;
    else if (source[i] === quote) return i + 1;
    else i += 1;
  }
  return source.length;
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
    else if (ch === "\n") return i;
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
      return i + 1;
    } else if (source[i] === "$" && source[i + 1] === "{") {
      emit(state, source.slice(start, i + 2), "@T@${");
      return i + 2;
    } else {
      i += 1;
    }
  }
  emit(state, source.slice(start), "@T@");
  return source.length;
}

/**
 * @param {string} source
 * @param {number} start
 */
function findCommentEnd(source, start) {
  if (source.startsWith("//", start)) {
    const end = source.indexOf("\n", start + 2);
    return end === -1 ? source.length : end;
  }
  if (source.startsWith("/*", start)) {
    const end = source.indexOf("*/", start + 2);
    return end === -1 ? source.length : end + 2;
  }
  return null;
}

/**
 * @param {ScanState} state
 * @param {number} i
 * @param {string} prevNonWs
 */
function scanCodeToken(state, i, prevNonWs) {
  const { source, literals, tplBraces } = state;
  const commentEnd = findCommentEnd(source, i);
  if (commentEnd !== null) {
    emit(state, " ");
    return { nextIndex: commentEnd, prevNonWs };
  }
  const ch = source[i];
  if (ch === "'" || ch === '"') {
    const end = scanQuotedLiteral(source, i, ch);
    const raw = source.slice(i, end);
    const idx = literals.length;
    const contentEnd = raw.endsWith(ch) && raw.length > 1 ? -1 : raw.length;
    literals.push(raw.slice(1, contentEnd));
    emit(state, raw, `@S${idx}@`);
    return { nextIndex: end, prevNonWs: ch };
  }
  if (ch === "`") {
    emit(state, ch);
    tplBraces.push(0);
    return { nextIndex: scanTemplateSegment(state, i + 1), prevNonWs: "`" };
  }
  if (ch === "/" && (prevNonWs === "" || REGEX_PREV_CHAR.test(prevNonWs))) {
    const end = scanRegexLiteral(source, i);
    emit(state, source.slice(i, end), "/re/");
    return { nextIndex: end, prevNonWs: "/" };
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

/** @param {string} source */
export function scanJsModule(source) {
  /** @type {ScanState} */
  const state = {
    source,
    out: { stripped: "", skeleton: "" },
    literals: [],
    tplBraces: [],
  };
  let prevNonWs = "";
  for (let i = 0; i < source.length; ) {
    const special = scanCodeToken(state, i, prevNonWs);
    if (special !== null) {
      i = special.nextIndex;
      prevNonWs = special.prevNonWs;
      continue;
    }
    const ch = source[i];
    emit(state, ch);
    const tplResume = stepTemplateBrace(state, i, ch);
    if (tplResume !== null) {
      i = tplResume;
      prevNonWs = "`";
      continue;
    }
    if (!/\s/.test(ch)) {
      prevNonWs = ch;
    }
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
  const normalized = posix.normalize(posix.join(posix.dirname(fileName), spec));
  if (normalized.startsWith("..") || normalized.startsWith("/")) {
    throw new Error(`${fileName}: parent escape import "${spec}" is forbidden`);
  }
}

/**
 * @param {string} fileName
 * @param {string} sourceText
 */
export function assertPureVendorModule(fileName, sourceText) {
  const { stripped, skeleton, literals } = scanJsModule(sourceText);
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
}
