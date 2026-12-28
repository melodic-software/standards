import { SourceTextBuilder, sliceSource } from "./source-text.mjs";

export const EVALUATORS = new Set(["iex", "invoke-expression"]);
const POWERSHELL_SWITCHES = [
  "-noprofileloadtime",
  "-nologo",
  "-noninteractive",
  "-noexit",
  "-interactive",
  "-login",
  "-sta",
  "-mta",
];
const POWERSHELL_COMMON_OPTIONS = new Set([
  ...["-erroraction", "-ea", "-errorvariable", "-ev", "-warningaction", "-wa"],
  ...["-warningvariable", "-wv", "-informationaction", "-ia", "-informationvariable", "-iv"],
  ...["-outbuffer", "-ob", "-outvariable", "-ov", "-pipelinevariable", "-pv"],
  ...["-progressaction", "-proga"],
]);

export const isShortFor = (name, option) => name.length > 1 && option.startsWith(name);
export const isOption = ({ text }) => text.startsWith("-") && text.length > 1;

export function readOptions(
  words,
  { start = 0, valued = new Set(), stopsAtOperand = false, optional, skip } = {},
) {
  const options = [];
  const operands = [];
  let at = start;
  while (at < words.length && (isOption(words[at]) || !stopsAtOperand)) {
    const word = words[at];
    at += 1;
    if (word.text === "--") {
      if (!stopsAtOperand) return { options, operands: operands.concat(words.slice(at)) };
      return { options, operands, next: at, endOfOptions: true };
    }
    if (!isOption(word)) {
      operands.push(word);
      continue;
    }
    if (skip?.test(word.text)) continue;
    const option = pushOptions(options, word, valued);
    if (valued.has(option.name)) at = readOptionArgument(option, words, at, optional);
  }
  return { options, operands, next: Math.min(at, words.length) };
}

function readOptionArgument(option, words, at, optional) {
  if (option.argument !== undefined) return at;
  const pattern = optional?.get(option.name);
  if (pattern && !pattern.test(words[at]?.text ?? "")) return at;
  option.argumentWord = words[at];
  option.argument = words[at]?.text;
  return at + 1;
}

function pushOptions(options, word, valued) {
  if (word.text.startsWith("--")) pushLongOption(options, word);
  else pushShortOptions(options, word, valued);
  return options.at(-1);
}

function pushLongOption(options, word) {
  const [name] = word.text.slice(2).split("=", 1);
  const valueAt = name.length + "--=".length;
  const argument = word.text.length < valueAt ? undefined : word.text.slice(valueAt);
  options.push({ name, word, argument });
}

function pushShortOptions(options, word, valued) {
  const { text } = word;
  for (let at = 1; at < text.length; at += 1) {
    const isLast = at === text.length - 1;
    const takesRest = valued.has(text[at]) && !isLast;
    options.push({ name: text[at], word, argument: takesRest ? text.slice(at + 1) : undefined });
    if (takesRest) break;
  }
}

export function joinWords(words) {
  const built = new SourceTextBuilder();
  for (const [at, { parts, line, origin }] of words.entries()) {
    if (at > 0) built.add(" ", line);
    for (const part of parts) built.addFrom(origin, part.text, part.at);
  }
  return built.build();
}

export function optionSource({ argument, word, argumentWord }) {
  if (argumentWord) return joinWords([argumentWord]);
  return sliceSource(joinWords([word]), word.text.length - argument.length, word.text.length);
}

function findPowerShellAssignment(words, start, offset) {
  for (let at = start; at < words.length; at += 1) {
    const { text } = words[at];
    const equals = text.indexOf("=", at === start ? offset : 0);
    if (equals === -1) continue;
    return equals === text.length - 1 ? { at: at + 1, offset: 0 } : { at, offset: equals + 1 };
  }
  return undefined;
}

export function skipPowerShellAssignments(words) {
  const start = words[0]?.text.toLowerCase() === "return" ? 1 : 0;
  let next = { at: start, offset: 0 };
  let command = next;
  while (next && "$[".includes(words[next.at]?.text[next.offset] ?? " ")) {
    next = findPowerShellAssignment(words, next.at, next.offset);
    command = next ?? command;
  }
  const { at, offset } = command;
  if (offset === 0) return words.slice(at);
  return [{ ...words[at], text: words[at].text.slice(offset) }, ...words.slice(at + 1)];
}

function powerShellFlag(text) {
  const flag = text.split(":", 1)[0].toLowerCase();
  return { flag, attached: text.length > flag.length + 1 };
}

function commandArgument(args, at, { flag, attached }, withArgs) {
  const start = attached ? at : at + 1;
  const offset = attached ? flag.length + 1 : 0;
  if (args[start]?.text.slice(offset) === "-") return { readsInput: true };
  return { start, offset, end: withArgs ? start + 1 : undefined };
}

function expressionArgument(args) {
  for (let at = 0; at < args.length; at += 1) {
    const option = powerShellFlag(args[at].text);
    if (isShortFor(option.flag, "-command")) return commandArgument(args, at, option, false);
    if (POWERSHELL_COMMON_OPTIONS.has(option.flag)) {
      if (!option.attached) at += 1;
    } else if (!/^-[a-z]+$/u.test(option.flag)) return { start: at, offset: 0 };
  }
}

function positionalProgram(args, at) {
  const { text } = args[at];
  if (at === args.length - 1 && /[\s;|&]/u.test(text) && !/\.ps1$/iu.test(text)) {
    return { start: at, offset: 0 };
  }
  return { readsInput: text === "-" };
}

function hostProgram(args) {
  let positional = true;
  for (let at = 0; at < args.length; at += 1) {
    const { text } = args[at];
    const option = powerShellFlag(text);
    const { flag } = option;
    const withArgs = flag === "-commandwithargs" || flag === "-cwa";
    if (withArgs || isShortFor(flag, "-command")) {
      return commandArgument(args, at, option, withArgs);
    }
    if (/^-(?:f|fi\w*|e|ec|en\w*)$/iu.test(text)) {
      return { readsInput: args[at + 1]?.text === "-" };
    }
    if (!positional) continue;
    if (!isOption(args[at])) return positionalProgram(args, at);
    positional = POWERSHELL_SWITCHES.some((name) => isShortFor(flag, name));
  }
}

export function powerShellProgram(name, args) {
  const program = EVALUATORS.has(name) ? expressionArgument(args) : hostProgram(args);
  return program ?? { readsInput: args[0] === undefined || args[0].text.startsWith("-") };
}
