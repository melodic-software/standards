const BLANK_RE = /[ \t]/u;
const WORD_END_RE = /[ \t\n;&|<>()]/u;
const REDIRECTION_RE = /&>>?|<<<|<<-|<<|<>|<&|<|>>|>&|>\||>/uy;
const DESCRIPTOR_RE = /^(?:\d+|\{\w+\})$/u;
const REFERENCE_RE = /\$(\{?)([A-Za-z_]\w*)/uy;
const GROUPING_OR_EXPANSION_RE = /[()$`]/gu;
const HEREDOC_REFERENCE_RE = /(?<!\\)\$\{?([A-Za-z_]\w*)/gu;
const RESERVED_WORDS = new Set("if then elif else do while until time { !".split(" "));
const CASE_DEPTH_CHANGES = new Map([
  ["case", 1],
  ["esac", -1],
]);
const BLOCK_CHANGES = new Map([
  ["if", openBlock],
  ["then", replaceBlock],
  ["elif", replaceBlock],
  ["else", replaceBlock],
  ["fi", closeBlock],
  ["do", (reader) => openBlock(reader, { isLoop: true })],
  ["done", closeBlock],
  ["case", openBlock],
  ["esac", closeBlock],
  ["}", closeBlock],
]);
const ARRAY_START_RE = /^\w+(?:\[[^\]]*\])?\+?=$/u;
export const FILE_SCOPE = -1;
const NEVER = Number.POSITIVE_INFINITY;
const DOUBLE_QUOTE_ESCAPES = '$`"\\';
const PROCESS_SUBSTITUTION_OPENERS = ["<(", ">("];

export function runTask(task) {
  const tasks = [task];
  let result;
  while (tasks.length > 0) {
    const { done, value } = tasks.at(-1).next(result);
    if (done) tasks.pop();
    else if (value) tasks.push(value);
    result = done ? value : undefined;
  }
  return result;
}

function matchAt(pattern, { text }, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function searchFrom(pattern, { text }, at) {
  pattern.lastIndex = at;
  return pattern.exec(text)?.index ?? text.length;
}

const startsWith = (reader, mark) => reader.text.startsWith(mark, reader.at);

function indexOrEnd(reader, mark, from) {
  const found = reader.text.indexOf(mark, from);
  return found < 0 ? reader.end : Math.min(found, reader.end);
}

function openBlock(reader, { isLoop = false } = {}) {
  reader.block = { parent: reader.block, isLoop };
}

function closeBlock(reader) {
  reader.block = reader.block.parent ?? reader.block;
}

function replaceBlock(reader) {
  closeBlock(reader);
  openBlock(reader);
}

function createWord({ at, scopes, block }) {
  const position = { start: at, scope: scopes.at(-1), block };
  return { ...position, raw: "", text: "", variables: [], substitutions: [], elements: null };
}

function readEscape(reader, word) {
  const escaped = reader.text[reader.at + 1] ?? "";
  if (escaped !== "\n") word.text += escaped;
  reader.at += 2;
}

function readSingleQuotes(reader, word) {
  const close = indexOrEnd(reader, "'", reader.at + 1);
  word.text += reader.text.slice(reader.at + 1, close);
  reader.at = close + 1;
}

function readAnsiQuotes(reader, word) {
  reader.at += 2;
  while (reader.at < reader.end && reader.text[reader.at] !== "'") {
    if (reader.text[reader.at] === "\\") {
      word.text += reader.text[reader.at];
      reader.at += 1;
    }
    word.text += reader.text[reader.at];
    reader.at += 1;
  }
  reader.at += 1;
}

function* readBackticks(reader, word) {
  const { text, lastBrace, end, scout } = reader;
  const start = reader.at + 1;
  let close = start;
  while (close < end && text[close] !== "`") close += text[close] === "\\" ? 2 : 1;
  if (reader !== scout) {
    reader.at = start;
    reader.end = Math.min(close, end);
    reader.scout = createScout({ text, lastBrace, end: reader.end });
    word.substitutions.push(yield readCommands(reader));
    Object.assign(reader, { end, scout });
  }
  reader.at = close + 1;
}

function* findClose(scout, from) {
  const { closes, text, end, at: resumeAt, pendingHeredocs } = scout;
  scout.pendingHeredocs = [];
  const levels = [[]];
  let at = from;
  while (levels.length > 0) {
    if (closes.has(at)) {
      at = closes.get(at);
      for (const position of levels.pop()) closes.set(position, at);
      continue;
    }
    levels.at(-1).push(at);
    at = searchFrom(GROUPING_OR_EXPANSION_RE, scout, at);
    if (at >= end) {
      at = NEVER;
    } else if (text[at] === "(") {
      at += 1;
      levels.push([]);
    } else if (text[at] === ")") {
      closes.set(at, at + 1);
    } else {
      scout.at = at;
      yield findExpansionReader(scout)(scout, createWord(scout));
      ({ at } = scout);
    }
  }
  Object.assign(scout, { at: resumeAt, pendingHeredocs });
  return at;
}

function* findArithmetic({ scout }, start) {
  const innerClose = yield findClose(scout, start);
  const close = yield findClose(scout, innerClose);
  return scout.text[close - 2] === ")" ? { start, close } : null;
}

function* readArithmetic(reader, word, { start, close }) {
  reader.at = start;
  while (reader.at < close) {
    const readExpansion = findExpansionReader(reader);
    if (readExpansion) yield readExpansion(reader, word);
    else reader.at += 1;
  }
}

function* readParameter(reader, word) {
  const inner = { ...word };
  reader.at += 2;
  while (reader.at < reader.end && reader.text[reader.at] !== "}") {
    const readPart = findPartReader(reader);
    if (readPart) yield readPart(reader, inner);
    else reader.at += 1;
  }
  reader.at += 1;
}

function* readSubstitution(reader, word) {
  reader.at += 2;
  word.substitutions.push(yield readCommands(reader, { closer: ")" }));
}

function* readReference(reader, word) {
  const [reference, brace, name] = matchAt(REFERENCE_RE, reader, reader.at) ?? ["$"];
  const isClosed = !brace || reader.lastBrace >= reader.at + reference.length;
  if (name && isClosed) word.variables.push(name);
  if (startsWith(reader, "${")) yield readParameter(reader, word);
  else reader.at += reference.length;
}

function* readDollar(reader, word) {
  const { at: start, expansions } = reader;
  const known = expansions?.get(start);
  if (known) {
    reader.at = known.end;
    word.text += known.text;
    return;
  }
  const arithmetic = startsWith(reader, "$((") ? yield findArithmetic(reader, start + 3) : null;
  const isSubstitution = !arithmetic && startsWith(reader, "$(");
  if (arithmetic) yield readArithmetic(reader, word, arithmetic);
  else if (isSubstitution) yield readSubstitution(reader, word);
  else yield readReference(reader, word);
  const text = isSubstitution ? "$()" : reader.text.slice(start, reader.at);
  word.text += text;
  expansions?.set(start, { end: reader.at, text });
}

function findExpansionReader(reader) {
  if (startsWith(reader, "`")) return readBackticks;
  return startsWith(reader, "$") ? readDollar : null;
}

function* readDoubleQuotes(reader, word) {
  reader.at += 1;
  while (reader.at < reader.end && !startsWith(reader, '"')) {
    const character = reader.text[reader.at];
    const readExpansion = findExpansionReader(reader);
    if (character === "\\") {
      if (!DOUBLE_QUOTE_ESCAPES.includes(reader.text[reader.at + 1])) word.text += character;
      readEscape(reader, word);
    } else if (readExpansion) {
      yield readExpansion(reader, word);
    } else {
      word.text += character;
      reader.at += 1;
    }
  }
  reader.at += 1;
}

function findPartReader(reader) {
  if (startsWith(reader, "\\")) return readEscape;
  if (startsWith(reader, "'")) return readSingleQuotes;
  if (startsWith(reader, "$'")) return readAnsiQuotes;
  return startsWith(reader, '"') ? readDoubleQuotes : findExpansionReader(reader);
}

function* readWord(reader) {
  const word = createWord(reader);
  if (PROCESS_SUBSTITUTION_OPENERS.some((opener) => startsWith(reader, opener))) {
    yield readSubstitution(reader, word);
  }
  while (reader.at < reader.end && !WORD_END_RE.test(reader.text[reader.at])) {
    const readPart = findPartReader(reader);
    if (readPart) {
      yield readPart(reader, word);
    } else {
      word.text += reader.text[reader.at];
      reader.at += 1;
    }
  }
  word.raw = reader.text.slice(word.start, reader.at);
  return word;
}

function skipBlanks(reader) {
  while (reader.at < reader.end) {
    if (startsWith(reader, "\\\n")) reader.at += 2;
    else if (BLANK_RE.test(reader.text[reader.at])) reader.at += 1;
    else break;
  }
}

function takeDescriptor(reader, { words }) {
  const last = words.at(-1);
  const isAttached = last && last.start + last.raw.length === reader.at;
  return isAttached && DESCRIPTOR_RE.test(last.raw) ? words.pop().raw : "0";
}

function* readRedirection(reader, { command }) {
  const [operator] = matchAt(REDIRECTION_RE, reader, reader.at);
  const descriptor = takeDescriptor(reader, command);
  reader.at += operator.length;
  skipBlanks(reader);
  const target = yield readWord(reader);
  const isProcess = operator === "<" && target.raw.startsWith("<(");
  if (operator === "<<<" || isProcess) command.inputs.push({ descriptor, word: target });
  if (operator !== "<<" && operator !== "<<-") return;
  reader.pendingHeredocs.push({
    command,
    descriptor,
    delimiter: target.text,
    isQuoted: target.raw !== target.text,
    isIndented: operator === "<<-",
  });
}

function readHeredoc(reader, { command, descriptor, delimiter, isQuoted, isIndented }) {
  const word = createWord(reader);
  let bodyEnd = reader.at;
  while (reader.at < reader.end) {
    const lineEnd = indexOrEnd(reader, "\n", reader.at);
    const line = reader.text.slice(reader.at, lineEnd);
    bodyEnd = reader.at;
    reader.at = lineEnd + 1;
    if ((isIndented ? line.replace(/^\t+/u, "") : line) === delimiter) break;
    bodyEnd = reader.at;
  }
  const text = reader.text.slice(word.start, bodyEnd);
  const variables = isQuoted
    ? []
    : Array.from(text.matchAll(HEREDOC_REFERENCE_RE), ([, name]) => name);
  command.inputs.push({ descriptor, word: { ...word, raw: text, text, variables } });
}

function readNewline(reader) {
  reader.at += 1;
  for (const heredoc of reader.pendingHeredocs.splice(0)) readHeredoc(reader, heredoc);
}

const createCommand = (pipedFrom) => ({ words: [], inputs: [], pipedFrom });

function isCommandStart({ words }) {
  const last = words.at(-1);
  return !last || last.isReserved;
}

function finishCommand(reader, frame, pipedFrom) {
  const { command } = frame;
  if (command.words.length > 0 || command.inputs.length > 0) {
    command.scope = reader.scopes.at(-1);
    command.block = frame.isConditional ? { parent: reader.block } : reader.block;
    frame.isConditional = false;
    reader.commands.push(command);
    frame.commands.push(command);
  }
  frame.command = createCommand(pipedFrom);
}

function readComment(reader) {
  reader.at = indexOrEnd(reader, "\n", reader.at);
}

function readLineEnd(reader, frame) {
  if (!frame.isArray) finishCommand(reader, frame);
  readNewline(reader);
}

function readClose(reader, frame) {
  finishCommand(reader, frame);
  reader.at += 1;
  frame.isClosed = frame.closer === ")" && frame.caseDepth <= 0;
}

function* readParenthesis(reader, frame) {
  const { command } = frame;
  const lastWord = command.words.at(-1);
  const last = lastWord?.raw ?? "";
  const canBeArithmetic = isCommandStart(command) || last === "for";
  const mayBeArithmetic = canBeArithmetic && startsWith(reader, "((");
  const arithmetic = mayBeArithmetic ? yield findArithmetic(reader, reader.at + 2) : null;
  if (arithmetic) {
    yield readArithmetic(reader, createWord(reader), arithmetic);
    return;
  }
  const isArray = ARRAY_START_RE.test(last);
  if (!isArray) finishCommand(reader, frame);
  const { at: start } = reader;
  reader.at += 1;
  const commands = yield readCommands(reader, { closer: ")", isArray });
  if (isArray) lastWord.elements = commands.flatMap(({ words }) => words);
  reader.isFunctionNext =
    Boolean(lastWord) && !isArray && reader.text.slice(start + 1, reader.at - 1).trim() === "";
}

function readPipe(reader, frame) {
  const { command } = frame;
  reader.at += startsWith(reader, "|&") ? 2 : 1;
  finishCommand(reader, frame, command);
  skipBlanks(reader);
  while (startsWith(reader, "\n")) {
    readNewline(reader);
    skipBlanks(reader);
  }
}

function readSeparator(reader, frame) {
  finishCommand(reader, frame);
  if (startsWith(reader, ";;")) replaceBlock(reader);
  frame.isConditional = startsWith(reader, "||") || startsWith(reader, "&&");
  reader.at += frame.isConditional ? 2 : 1;
}

function* readArgument(reader, frame) {
  const canBeKeyword = isCommandStart(frame.command);
  const word = yield readWord(reader);
  const isPlain = word.text === word.raw;
  word.isReserved = canBeKeyword && isPlain && RESERVED_WORDS.has(word.raw);
  frame.command.words.push(word);
  if (canBeKeyword && isPlain) {
    frame.caseDepth += CASE_DEPTH_CHANGES.get(word.raw) ?? 0;
    BLOCK_CHANGES.get(word.raw)?.(reader);
  }
  const isFunctionKeyword = frame.command.words[0].raw === "function";
  if (word.raw === "{" && (canBeKeyword || isFunctionKeyword)) {
    const isFunction = isFunctionKeyword || reader.isFunctionNext;
    reader.scopes.push(isFunction ? word.start : reader.scopes.at(-1));
    openBlock(reader);
    if (isFunctionKeyword) finishCommand(reader, frame);
  }
  if (word.raw === "}" && canBeKeyword && reader.scopes.length > 1) reader.scopes.pop();
  reader.isFunctionNext = false;
}

const TOKEN_READERS = [
  ["#", readComment],
  ["\n", readLineEnd],
  ["<(", readArgument],
  [">(", readArgument],
  ["(", readParenthesis],
  [")", readClose],
  ["||", readSeparator],
  ["|", readPipe],
  [";", readSeparator],
  ["&>", readRedirection],
  ["&", readSeparator],
  ["<", readRedirection],
  [">", readRedirection],
  ["", readArgument],
];

function* readCommands(reader, { closer = "", isArray = false } = {}) {
  const { block } = reader;
  const frame = { command: createCommand(), commands: [], caseDepth: 0, closer, isArray };
  openBlock(reader);
  skipBlanks(reader);
  while (reader.at < reader.end && !frame.isClosed) {
    const [, readToken] = TOKEN_READERS.find(([mark]) => startsWith(reader, mark));
    yield readToken(reader, frame);
    if (!frame.isClosed) skipBlanks(reader);
  }
  finishCommand(reader, frame);
  reader.block = block;
  return frame.commands;
}

function createReader(source) {
  return {
    ...source,
    at: 0,
    commands: [],
    pendingHeredocs: [],
    scopes: [FILE_SCOPE],
    isFunctionNext: false,
  };
}

function createScout(source) {
  const scout = createReader(source);
  scout.scout = scout;
  scout.expansions = new Map();
  scout.closes = new Map([[NEVER, NEVER]]);
  return scout;
}

export function parseShellCommands(text) {
  const source = { text, lastBrace: text.lastIndexOf("}"), end: text.length };
  const reader = createReader(source);
  reader.scout = createScout(source);
  runTask(readCommands(reader));
  return reader.commands;
}
