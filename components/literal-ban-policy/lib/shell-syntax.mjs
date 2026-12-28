import { sliceSource, unescapeSource } from "./source-text.mjs";

const MAX_NESTING = 50;
const MAX_HEREDOC_NESTING = 5;
const BLANKS_RE = /[^\S\n]+/y;
const OPERATOR_RE = /\|\||&&|;;&|;;|;&|\|&|[;&|]/y;
const REDIRECT_RE = /(?<descriptor>\d*)(?<operator>&>>?|<<<|<<-?|<>|[<>]&|>\||>>|[<>](?!\())/y;
const REDIRECT_START_RE = /[<>&\d]/;
const OPERATOR_START_RE = /[;&|]/;
const PLAIN_RE = /[^\s\\'"`$;&|<>()]+/y;
const QUOTED_PLAIN_RE = /[^"\\`$]+/y;
const ARGUMENT_PLAIN_RE = /[^}"'\\`$]+/y;
const ARITHMETIC_PLAIN_RE = /[^()`$\\]+/y;
const SUBSCRIPT_PLAIN_RE = /[^\]`$\\]+/y;
const ANSI_STRING_RE = /\$'(?<text>[^'\\]*(?:\\.[^'\\]*)*)'/sy;
const BACKTICK_RE = /`(?<text>[^`\\]*(?:\\.[^`\\]*)*)`/sy;
const HEREDOC_PLAIN_RE = /[^\\`$]+/y;
const SUBSTITUTION_RE = /\$\(|`|\$\{/u;
const LEADING_ZEROS_RE = /^0+(?=\d+$)/u;
const FUNCTION_PARENTHESES_RE = /[^\S\n]*\([^\S\n]*\)/y;
const TIME_OPTION_RE = /-p(?=$|[\s();&|<>])/y;
const NAMED_DESCRIPTOR_RE = /^\{\w+\}$/u;
const STANDARD_INPUT = "0";
const STANDARD_OUTPUT = "1";
const ERROR_TO_OUTPUT = {
  descriptor: "2",
  operator: ">&",
  target: { text: STANDARD_OUTPUT, parts: [] },
};
export const PROCESS_SUBSTITUTION = "<()";
const NAME_RE = /[A-Za-z_]\w*|\d|[@*#?$!-]/y;
const PLAIN_BRACED_RE = /\$\{[A-Za-z_]\w*\}/y;
const BRACED_NAME_RE = /[!#]?(?:\w+|[@*#?$!-])/y;
const EXPANSION_OPERATOR_RE = /:?[-=?+]|[^}]/y;
const ASSIGNED_ARRAY_RE = /^\w+(?:\[[^\]]*\])?\+?=$/u;
const NEVER_EMPTY_NAME_RE = /^(?:#.*|[#?$0-])$/su;
const BLOCK_ENDS = {
  "{": "}",
  if: "fi",
  while: "done",
  until: "done",
  for: "done",
  select: "done",
};
const SKIPPED_WORDS = new Set([
  ...["then", "elif", "else", "do", "!", "coproc"],
  ...["}", "fi", "done", "esac"],
]);

const isUnquoted = ({ parts }) => parts.length === 1 && parts[0].isQuoted === false;
const hideLists = (parts) =>
  parts.flatMap(({ list }) => (list ? [{ text: "", list, isHidden: true }] : []));
export const toDescriptor = (text) => text.replace(LEADING_ZEROS_RE, "");
const isCommand = (stage) => stage !== null && stage.list === undefined;

function append(parts, added) {
  for (const part of added) parts.push(part);
}

class ShellParser {
  constructor(origin, { isPowerShell = false, nesting = 0, heredocNesting = 0 }) {
    this.origin = origin;
    this.source = origin.text;
    this.at = 0;
    this.nesting = nesting;
    this.heredocNesting = heredocNesting;
    this.parentheses = 0;
    this.isPowerShell = isPowerShell;
    this.escape = isPowerShell ? "`" : "\\";
    this.lastExpressionEnd = this.source.lastIndexOf("}}");
    this.pendingHeredocs = [];
    this.hasOpenBacktick = false;
  }

  match(regex) {
    regex.lastIndex = this.at;
    const found = regex.exec(this.source);
    if (found) this.at = regex.lastIndex;
    return found;
  }

  take(regex) {
    const start = this.at;
    regex.lastIndex = start;
    if (!regex.test(this.source)) return "";
    this.at = regex.lastIndex;
    return this.source.slice(start, this.at);
  }

  startsWith(text) {
    return this.source.startsWith(text, this.at);
  }

  isAtEnd() {
    return this.at >= this.source.length;
  }

  newlineFrom(offset) {
    const newline = this.source.indexOf("\n", offset);
    return newline === -1 ? this.source.length : newline;
  }

  currentLine() {
    return this.origin.lineAt(this.at);
  }

  nest(read) {
    this.nesting += 1;
    const result = read();
    this.nesting -= 1;
    return result;
  }

  readParenthesizedList() {
    this.parentheses += 1;
    const list = this.nest(() => this.readList(")"));
    this.parentheses -= 1;
    return list;
  }

  skipBlanks() {
    while (this.take(BLANKS_RE) !== "" || this.skipContinuation());
  }

  skipContinuation() {
    if (!this.startsWith(`${this.escape}\n`)) return false;
    this.at += 2;
    return true;
  }

  skipEscape() {
    if (!this.startsWith("\\")) return false;
    this.at += 2;
    return true;
  }

  skipComment() {
    this.at = this.newlineFrom(this.at);
  }

  readList(closer) {
    const state = { closer, list: [], pipeline: [], stage: null, isPiped: false };
    while (!this.isAtEnd() && !state.isClosed) this.readToken(state);
    this.endPipeline(state);
    return state.list;
  }

  endPipeline(state) {
    if (state.pipeline.length > 0) state.list.push(state.pipeline);
    Object.assign(state, { pipeline: [], stage: null, isPiped: false });
  }

  addStage(state, stage) {
    const { isPiped } = state;
    if (!isPiped) this.endPipeline(state);
    if (state.isFunctionNamed) stage.isFunctionBody = true;
    Object.assign(state, { stage, isPiped: false, isFunctionNamed: false });
    state.pipeline.push(stage);
    return stage;
  }

  addCommand(state) {
    const line = this.currentLine();
    const command = { words: [], line, endLine: line };
    return this.addStage(state, command);
  }

  readToken(state) {
    this.skipBlanks();
    if (this.isAtEnd()) return;
    const character = this.source[this.at];
    if (character === "\n") this.readNewline(state);
    else if (character === "#") this.skipComment();
    else if (character === "(") this.readGroup(state);
    else if (character === ")") this.closeParenthesis(state);
    else if (this.isPowerShell && this.skipPowerShellSyntax(state)) return;
    else if (REDIRECT_START_RE.test(character) && this.readRedirect(state)) return;
    else if (OPERATOR_START_RE.test(character)) this.readOperator(state);
    else this.readCommandWord(state);
  }

  skipPowerShellSyntax(state) {
    if (this.startsWith("<#")) {
      const end = this.source.indexOf("#>", this.at);
      this.at = end === -1 ? this.source.length : end + 2;
      return true;
    }
    if (!this.startsWith("{") && !this.startsWith("}")) return false;
    this.at += 1;
    this.endPipeline(state);
    return true;
  }

  readNewline(state) {
    this.at += 1;
    this.readHeredocBodies();
    if (state.isPiped || this.isPowerShell) state.stage = null;
    else this.endPipeline(state);
  }

  readOperator(state) {
    const operator = this.take(OPERATOR_RE);
    if (operator === "|" || operator === "|&") {
      const writer = state.pipeline.at(-1);
      if (operator === "|&" && writer)
        writer.redirects = [...(writer.redirects ?? []), ERROR_TO_OUTPUT];
      Object.assign(state, { stage: null, isPiped: state.pipeline.length > 0 });
      return;
    }
    this.endPipeline(state);
    if (state.closer === "esac" && operator.startsWith(";") && operator !== ";") {
      this.skipCasePattern();
    }
  }

  readGroup(state) {
    if (!this.isPowerShell && state.stage?.words?.length === 1 && this.skipFunctionParentheses()) {
      this.endPipeline(state);
      state.isFunctionNamed = true;
      return;
    }
    if (!this.isPowerShell && this.startsWith("((") && !isCommand(state.stage)) {
      this.at += 2;
      const parts = this.readArithmetic();
      this.addCommand(state).words.push(this.toWord(parts, this.currentLine()));
      return;
    }
    const at = this.at;
    this.at += 1;
    if (this.nesting >= MAX_NESTING) return;
    const line = this.currentLine();
    const list = this.readParenthesizedList();
    if (this.isPowerShell) {
      const previous = state.stage?.words?.at(-1)?.text;
      const isArgument = previous && !previous.endsWith("=") && !/^return$/iu.test(previous);
      if (state.stage?.list || isArgument) {
        this.addWord(state.stage, this.toWord([{ text: "()", at, list }], line));
        return;
      }
      this.addStage(state, { list, isSubshell: true, isPowerShell: true, words: [] });
      return;
    }
    this.addStage(state, { list, isSubshell: true });
  }

  skipFunctionParentheses() {
    return this.take(FUNCTION_PARENTHESES_RE) !== "";
  }

  closeParenthesis(state) {
    if (state.closer !== ")" && this.parentheses > 0) {
      state.isClosed = true;
      return;
    }
    this.at += 1;
    if (state.closer === ")") state.isClosed = true;
    else this.endPipeline(state);
  }

  readRedirect(state) {
    const found = this.match(REDIRECT_RE);
    if (!found) return false;
    const { operator } = found.groups;
    const stage = state.stage ?? this.addCommand(state);
    const written = found.groups.descriptor || this.takeNamedDescriptor(stage, found.index);
    const isInput = operator.startsWith("<");
    const descriptor = toDescriptor(written || (isInput ? STANDARD_INPUT : STANDARD_OUTPUT));
    this.skipBlanks();
    const target = this.readWord();
    stage.redirects ??= [];
    stage.redirects.push({ descriptor, operator, target });
    if (isInput) this.redirectInput(stage, { descriptor, operator, target });
    if (isCommand(stage)) stage.endLine = this.currentLine();
    return true;
  }

  takeNamedDescriptor({ words = [] }, operatorAt) {
    const isNamed =
      this.source[operatorAt - 1] === "}" && NAMED_DESCRIPTOR_RE.test(words.at(-1)?.text ?? "");
    return isNamed ? words.pop().text : "";
  }

  redirectInput(stage, { descriptor, operator, target }) {
    stage.inputs ??= new Map();
    if (operator === "<<" || operator === "<<-") {
      const heredoc = this.addHeredoc(target, { isIndented: operator === "<<-" });
      stage.heredocs ??= [];
      stage.heredocs.push(heredoc);
      stage.inputs.set(descriptor, heredoc);
    } else if (operator === "<<<") {
      stage.inputs.set(descriptor, { word: target });
    } else if (operator !== "<&") {
      stage.inputs.set(descriptor, {});
    } else if (toDescriptor(target.text) !== descriptor) {
      stage.inputs.set(descriptor, stage.inputs.get(toDescriptor(target.text)) ?? {});
    }
  }

  addHeredoc({ text, parts }, { isIndented }) {
    const isExpanded = parts.every(({ isQuoted }) => isQuoted === false);
    const heredoc = { delimiter: text, isExpanded, isIndented, expansions: [] };
    this.pendingHeredocs.push(heredoc);
    return heredoc;
  }

  readHeredocBodies() {
    for (const heredoc of this.pendingHeredocs.splice(0)) {
      const start = this.at;
      let end = start;
      let isOpen = true;
      while (isOpen && !this.isAtEnd()) {
        const lineEnd = this.newlineFrom(this.at);
        const line = this.source.slice(this.at, lineEnd);
        end = this.at;
        this.at = Math.min(lineEnd + 1, this.source.length);
        const candidate = heredoc.isIndented ? line.replace(/^\t+/u, "") : line;
        isOpen = candidate !== heredoc.delimiter;
      }
      this.readHeredocBody(heredoc, start, isOpen ? this.at : end);
    }
  }

  readHeredocBody(heredoc, from, to) {
    heredoc.body = sliceSource(this.origin, from, to);
    if (!heredoc.isExpanded) return;
    const isTooDeep =
      this.nesting >= MAX_NESTING ||
      this.heredocNesting >= MAX_HEREDOC_NESTING ||
      this.isPowerShell;
    if (isTooDeep || !SUBSTITUTION_RE.test(heredoc.body.text)) return;
    heredoc.expansions = new ShellParser(heredoc.body, {
      nesting: this.nesting + 1,
      heredocNesting: this.heredocNesting + 1,
    }).readExpansions();
  }

  readExpansions() {
    const parts = [];
    while (!this.isAtEnd()) {
      if (this.take(HEREDOC_PLAIN_RE) !== "" || this.skipEscape()) continue;
      if (!this.readDollarOrBacktick(parts, { isInString: true })) this.at += 1;
    }
    return parts;
  }

  readCommandWord(state) {
    const word = this.readWord();
    if (state.stage?.words) {
      this.addWord(state.stage, word);
      return;
    }
    if (!this.isPowerShell && isUnquoted(word) && this.readReservedWord(state, word.text)) return;
    const command = this.addCommand(state);
    command.line = word.line;
    this.addWord(command, word);
    if (word.text === "[[" && isUnquoted(word)) this.readTest(command);
  }

  addWord(command, word) {
    command.words.push(word);
    command.endLine = this.currentLine();
  }

  readReservedWord(state, text) {
    if (text === state.closer) {
      state.isClosed = true;
      return true;
    }
    if (SKIPPED_WORDS.has(text)) return true;
    if (text === "time") {
      this.skipBlanks();
      return !this.startsWith("-") || this.take(TIME_OPTION_RE) !== "";
    }
    if (text === "function") {
      this.skipBlanks();
      this.readWord();
      this.skipFunctionParentheses();
      state.isFunctionNamed = true;
      return true;
    }
    const closer = text === "case" ? "esac" : BLOCK_ENDS[text];
    if (closer === undefined || this.nesting >= MAX_NESTING) return false;
    if (text === "case") this.skipCaseSubject();
    this.addStage(state, { list: this.nest(() => this.readList(closer)) });
    return true;
  }

  skipCaseSubject() {
    let isIn = false;
    while (!this.isAtEnd() && !isIn) {
      this.skipBlanks();
      if (this.startsWith("\n") || this.take(OPERATOR_RE) !== "") return;
      const word = this.readWord();
      isIn = word.text === "in" && isUnquoted(word);
    }
    this.skipCasePattern();
  }

  skipCasePattern() {
    while (!this.isAtEnd()) {
      this.skipBlanks();
      if (this.startsWith("#")) this.skipComment();
      if (this.startsWith("\n") || this.startsWith("(") || this.startsWith("|")) {
        this.at += 1;
        continue;
      }
      if (this.startsWith(")")) {
        this.at += 1;
        return;
      }
      const start = this.at;
      const { text } = this.readWord();
      if (text === "esac") {
        this.at = start;
        return;
      }
    }
  }

  readTest(command) {
    let isContinued = false;
    while (!this.isAtEnd()) {
      this.skipBlanks();
      if (this.startsWith("\n")) {
        if (!isContinued) return;
        this.at += 1;
        continue;
      }
      isContinued = this.startsWith("&&") || this.startsWith("||");
      if (isContinued) {
        this.at += 2;
        continue;
      }
      const word = this.readWord();
      this.addWord(command, word);
      if (word.text === "]]") return;
    }
  }

  toWord(parts, line) {
    let text = "";
    for (const part of parts) text += part.text;
    return { parts, line, text, origin: this.origin };
  }

  readWord() {
    const line = this.currentLine();
    const parts = [];
    const start = this.at;
    while (!this.isAtEnd()) {
      const at = this.at;
      const text = this.take(PLAIN_RE);
      if (text !== "") {
        const part = { text, isQuoted: false, at };
        if (at === start && /\s/u.test(this.source[this.at])) return this.toWord([part], line);
        parts.push(part);
      } else if (!this.readWordPart(parts)) break;
    }
    if (this.at === start && !this.isAtEnd() && !this.startsWith("\n")) {
      parts.push({ text: this.source[this.at], isQuoted: false, at: this.at });
      this.at += 1;
    }
    return this.toWord(parts, line);
  }

  readWordPart(parts) {
    const character = this.source[this.at];
    if (character === "'") return this.readSingleQuoted(parts);
    if (character === '"') return this.readDoubleQuoted(parts);
    if (character === "(") return this.readArray(parts);
    if (character === "<" || character === ">") return this.readProcessSubstitution(parts);
    return this.readEscape(parts) || this.readDollarOrBacktick(parts);
  }

  readEscape(parts) {
    if (this.source[this.at] === "\\" && this.isPowerShell) {
      parts.push({ text: "\\", isQuoted: false, at: this.at });
      this.at += 1;
      return true;
    }
    if (this.source[this.at] !== this.escape) return false;
    if (!this.skipContinuation()) {
      parts.push({ text: this.source[this.at + 1] ?? "", isQuoted: true, at: this.at });
      this.at += 2;
    }
    return true;
  }

  readSingleQuoted(parts) {
    const end = this.source.indexOf("'", this.at + 1);
    const isOpen = end === -1;
    const text = isOpen ? "'" : this.source.slice(this.at + 1, end);
    parts.push({ text, isQuoted: true, at: this.at + 1 });
    this.at = isOpen ? this.at + 1 : end + 1;
    return true;
  }

  readDoubleQuoted(parts) {
    this.at += 1;
    parts.push({ text: "", isQuoted: true, at: this.at });
    while (!this.isAtEnd() && !this.startsWith('"')) this.readQuotedPart(parts, QUOTED_PLAIN_RE);
    this.at += 1;
    return true;
  }

  readQuotedPart(parts, plainRegex) {
    const at = this.at;
    const plain = this.take(plainRegex);
    if (plain !== "") {
      parts.push({ text: plain, isQuoted: true, at });
      return;
    }
    if (this.source[this.at] === this.escape) {
      if (this.skipContinuation()) return;
      const next = this.source[this.at + 1] ?? "";
      const isEscaped = this.isPowerShell || '"\\$`}'.includes(next);
      parts.push({ text: isEscaped ? next : `\\${next}`, isQuoted: true, at });
      this.at += 2;
      return;
    }
    if (this.readDollarOrBacktick(parts, { isInString: true })) return;
    parts.push({ text: this.source[this.at], isQuoted: true, at });
    this.at += 1;
  }

  readArray(parts) {
    const isArray = ASSIGNED_ARRAY_RE.test(parts.length === 1 ? parts[0].text : "");
    if (!isArray || this.nesting >= MAX_NESTING) return false;
    this.nest(() => this.readArrayItems(parts));
    return true;
  }

  readArrayItems(parts) {
    this.at += 1;
    while (!this.isAtEnd() && !this.startsWith(")")) {
      this.skipBlanks();
      if (this.startsWith("#")) this.skipComment();
      else if (this.startsWith("\n")) this.at += 1;
      else if (!this.startsWith(")")) {
        append(
          parts,
          this.readWord().parts.filter(({ list, argument }) => list || argument),
        );
      }
    }
    this.at += 1;
  }

  readProcessSubstitution(parts) {
    if (this.source[this.at + 1] !== "(" || this.nesting >= MAX_NESTING) return false;
    const at = this.at;
    this.at += 2;
    parts.push({ text: PROCESS_SUBSTITUTION, list: this.readParenthesizedList(), at });
    return true;
  }

  readDollarOrBacktick(parts, { isInString = false } = {}) {
    if (this.source[this.at] === "`") return this.readBacktick(parts, isInString);
    if (this.source[this.at] !== "$") return false;
    const { at } = this;
    const text = this.take(PLAIN_BRACED_RE);
    if (text !== "") {
      parts.push({ text, name: text.slice(2, -1), isValue: false, isInString, at });
      return true;
    }
    const isTooDeep = this.nesting >= MAX_NESTING;
    if (!isTooDeep && this.startsWith("$((")) {
      this.at += 3;
      const nested = this.nest(() => this.readArithmetic());
      parts.push({ text: "$(())", isValue: true, isInString, at });
      append(parts, nested);
      return true;
    }
    if (!isTooDeep && this.startsWith("$(")) {
      this.at += 2;
      parts.push({ text: "$()", list: this.readParenthesizedList(), isInString, at });
      return true;
    }
    if (this.startsWith("${{") && this.lastExpressionEnd > this.at) {
      const end = this.source.indexOf("}}", this.at) + 2;
      parts.push({ text: this.source.slice(at, end), isExpression: true, isInString, at });
      this.at = end;
      return true;
    }
    if (!isTooDeep && this.startsWith("${")) {
      append(
        parts,
        this.nest(() => this.readBracedVariable(isInString)),
      );
      return true;
    }
    return this.readSimpleDollar(parts, isInString);
  }

  readSimpleDollar(parts, isInString) {
    const { at } = this;
    const ansiString = isInString ? null : this.match(ANSI_STRING_RE);
    if (ansiString) {
      parts.push({ text: ansiString.groups.text, isQuoted: true, at: at + 2 });
      return true;
    }
    this.at += 1;
    const name = this.take(NAME_RE);
    const isTranslated = !isInString && this.startsWith('"');
    if (name !== "") {
      const isValue = NEVER_EMPTY_NAME_RE.test(name);
      parts.push({ text: `$${name}`, name, isValue, isInString, at });
    } else if (!isTranslated) {
      parts.push({ text: "$", isQuoted: true, at });
    }
    return true;
  }

  readBacktick(parts, isInString) {
    const { at } = this;
    const found = this.isPowerShell || this.hasOpenBacktick ? null : this.match(BACKTICK_RE);
    this.hasOpenBacktick = !found;
    if (!found || this.nesting >= MAX_NESTING) {
      parts.push({ text: "`", isQuoted: true, at });
      if (!found) this.at += 1;
      return true;
    }
    const escapable = isInString ? '$`\\"' : "$`\\";
    const inner = unescapeSource(this.origin, { from: at + 1, to: this.at - 1, escapable });
    const list = new ShellParser(inner, {
      nesting: this.nesting + 1,
      heredocNesting: this.heredocNesting,
    }).readList(null);
    parts.push({ text: "$()", list, isInString, at });
    return true;
  }

  readArithmetic() {
    const parts = [];
    let depth = 2;
    while (depth > 0 && !this.isAtEnd()) {
      if (this.take(ARITHMETIC_PLAIN_RE) !== "" || this.skipEscape()) continue;
      if (this.readDollarOrBacktick(parts, { isInString: true })) continue;
      depth += this.startsWith("(") ? 1 : -1;
      this.at += 1;
    }
    return hideLists(parts);
  }

  readBracedVariable(isInString) {
    const start = this.at;
    this.at += 2;
    const nested = [];
    const base = this.take(BRACED_NAME_RE);
    if (base !== "" && this.startsWith("[")) this.readSubscript(nested);
    const name = this.source.slice(start + 2, this.at);
    const operator = this.take(EXPANSION_OPERATOR_RE);
    const argument = [];
    while (!this.isAtEnd() && !this.startsWith("}")) this.readArgumentPart(argument, isInString);
    this.at += 1;
    const text = this.source.slice(start, this.at);
    const isValue = NEVER_EMPTY_NAME_RE.test(base) && (operator === "" || base.length > 1);
    return [
      { text, name, operator, argument, isValue, isInString, at: start },
      ...hideLists(nested),
    ];
  }

  readSubscript(nested) {
    while (!this.isAtEnd() && !this.startsWith("]")) {
      if (this.take(SUBSCRIPT_PLAIN_RE) !== "" || this.skipEscape()) continue;
      this.readDollarOrBacktick(nested, { isInString: true });
    }
    this.at += 1;
  }

  readArgumentPart(argument, isInString) {
    if (this.startsWith('"')) this.readDoubleQuoted(argument);
    else if (this.startsWith("'") && !isInString) this.readSingleQuoted(argument);
    else this.readQuotedPart(argument, ARGUMENT_PLAIN_RE);
  }
}

export function parseShell(source, { isPowerShell }) {
  return new ShellParser(source, { isPowerShell }).readList(null);
}
