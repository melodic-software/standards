const BLANK_RE = /[ \t]/u;
const WORD_END_RE = /[ \t\n;&|<>()]/u;
const REDIRECTION_RE = /&>>?|<<<|<<-|<<|<>|<&|<|>>|>&|>\||>/uy;
const DESCRIPTOR_RE = /^(?:\d+|\{\w+\})$/u;
const REFERENCE_RE = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)[^}]*\})/uy;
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
const DOUBLE_QUOTE_ESCAPES = '$`"\\';
const PROCESS_SUBSTITUTION_OPENERS = ["<(", ">("];

function matchAt(pattern, { text }, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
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

function readBackticks(reader, word) {
  const outerEnd = reader.end;
  reader.at += 1;
  let close = reader.at;
  while (close < outerEnd && reader.text[close] !== "`") {
    close += reader.text[close] === "\\" ? 2 : 1;
  }
  reader.end = Math.min(close, outerEnd);
  word.substitutions.push(readCommands(reader));
  reader.end = outerEnd;
  reader.at = close + 1;
}

function readArithmetic(reader, word, opener = "((") {
  const { at: start } = reader;
  if (reader.notArithmetic.has(start)) return false;
  const commandCount = reader.commands.length;
  reader.at += opener.length;
  let depth = 2;
  while (reader.at < reader.end && depth > 0) {
    if (readExpansion(reader, word)) continue;
    const character = reader.text[reader.at];
    reader.at += 1;
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
  }
  if (depth === 0 && reader.text[reader.at - 2] === ")") return true;
  reader.notArithmetic.add(start);
  reader.at = start;
  reader.commands.length = commandCount;
  return false;
}

function readParameter(reader, word) {
  const inner = createWord(reader);
  reader.at += 2;
  while (reader.at < reader.end && reader.text[reader.at] !== "}") {
    if (!readQuotesOrExpansion(reader, inner)) reader.at += 1;
  }
  reader.at += 1;
  word.variables.push(...inner.variables);
  word.substitutions.push(...inner.substitutions);
}

function readSubstitution(reader, word) {
  reader.at += 2;
  word.substitutions.push(readCommands(reader, { closer: ")" }));
}

function readReference(reader, word) {
  const [, plainName, bracedName] = matchAt(REFERENCE_RE, reader, reader.at) ?? [];
  const name = plainName ?? bracedName;
  if (name) word.variables.push(name);
  if (startsWith(reader, "${")) readParameter(reader, word);
  else reader.at += 1 + (plainName?.length ?? 0);
}

function readExpansion(reader, word) {
  if (startsWith(reader, "`")) {
    readBackticks(reader, word);
    return true;
  }
  if (!startsWith(reader, "$")) return false;
  const { at: start } = reader;
  const isArithmetic = startsWith(reader, "$((") && readArithmetic(reader, word, "$((");
  if (!isArithmetic && startsWith(reader, "$(")) {
    readSubstitution(reader, word);
    word.text += "$()";
    return true;
  }
  if (!isArithmetic) readReference(reader, word);
  word.text += reader.text.slice(start, reader.at);
  return true;
}

function readDoubleQuotes(reader, word) {
  reader.at += 1;
  while (reader.at < reader.end && !startsWith(reader, '"')) {
    const character = reader.text[reader.at];
    if (character === "\\") {
      if (!DOUBLE_QUOTE_ESCAPES.includes(reader.text[reader.at + 1])) word.text += character;
      readEscape(reader, word);
    } else if (!readExpansion(reader, word)) {
      word.text += character;
      reader.at += 1;
    }
  }
  reader.at += 1;
}

function readQuotesOrExpansion(reader, word) {
  if (startsWith(reader, "\\")) readEscape(reader, word);
  else if (startsWith(reader, "'")) readSingleQuotes(reader, word);
  else if (startsWith(reader, "$'")) readAnsiQuotes(reader, word);
  else if (startsWith(reader, '"')) readDoubleQuotes(reader, word);
  else return readExpansion(reader, word);
  return true;
}

function readWord(reader) {
  const word = createWord(reader);
  if (PROCESS_SUBSTITUTION_OPENERS.some((opener) => startsWith(reader, opener))) {
    readSubstitution(reader, word);
  }
  while (reader.at < reader.end && !WORD_END_RE.test(reader.text[reader.at])) {
    if (readQuotesOrExpansion(reader, word)) continue;
    word.text += reader.text[reader.at];
    reader.at += 1;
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

function readRedirection(reader, { command }) {
  const [operator] = matchAt(REDIRECTION_RE, reader, reader.at);
  const descriptor = takeDescriptor(reader, command);
  reader.at += operator.length;
  skipBlanks(reader);
  const target = readWord(reader);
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
const isCommandStart = ({ words }) => words.every(({ raw }) => RESERVED_WORDS.has(raw));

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

function readParenthesis(reader, frame) {
  const { command } = frame;
  const lastWord = command.words.at(-1);
  const last = lastWord?.raw ?? "";
  const canBeArithmetic = isCommandStart(command) || last === "for";
  const isArithmetic = canBeArithmetic && startsWith(reader, "((");
  if (isArithmetic && readArithmetic(reader, createWord(reader))) return;
  const isArray = ARRAY_START_RE.test(last);
  if (!isArray) finishCommand(reader, frame);
  const { at: start } = reader;
  reader.at += 1;
  const commands = readCommands(reader, { closer: ")", isArray });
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

function readArgument(reader, frame) {
  const canBeKeyword = isCommandStart(frame.command);
  const word = readWord(reader);
  frame.command.words.push(word);
  if (canBeKeyword) {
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

function readCommands(reader, { closer = "", isArray = false } = {}) {
  const { block } = reader;
  const frame = { command: createCommand(), commands: [], caseDepth: 0, closer, isArray };
  openBlock(reader);
  skipBlanks(reader);
  while (reader.at < reader.end && !frame.isClosed) {
    const [, readToken] = TOKEN_READERS.find(([mark]) => startsWith(reader, mark));
    readToken(reader, frame);
    if (!frame.isClosed) skipBlanks(reader);
  }
  finishCommand(reader, frame);
  reader.block = block;
  return frame.commands;
}

export function parseShellCommands(text) {
  const reader = {
    text,
    at: 0,
    end: text.length,
    commands: [],
    pendingHeredocs: [],
    notArithmetic: new Set(),
    scopes: [FILE_SCOPE],
    isFunctionNext: false,
  };
  readCommands(reader);
  return reader.commands;
}
