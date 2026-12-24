import { FILE_SCOPE, parseShellCommands } from "./shell-commands.mjs";
import { kindOf } from "./suppression-scanner.mjs";

const LANGUAGES = [
  {
    name: "awk",
    executable: /^(?:[gmn]|original-)?awk$/u,
    variable: "[gmn]?awk",
    code: /^(?:-e|--source)(?:=|$)/u,
    file: /^(?:-f|--file)$/u,
    oneValue: /^(?:-[Fiv]|--assign|--field-separator|--include)$/u,
    readsProgramFrom: "argument",
    run: "awk -f <name>.awk",
  },
  {
    name: "jq",
    executable: /^jq$/u,
    variable: "jq",
    file: /^(?:-[a-zA-Z]*f|--from-file)$/u,
    oneValue: /^(?:-L|--indent)$/u,
    twoValues: /^--(?:arg|argjson|rawfile|slurpfile)$/u,
    readsProgramFrom: "argument",
    run: "jq -f <name>.jq",
  },
  {
    name: "Python",
    executable: /^(?:python|pypy)[\d.]*$/u,
    variable: "py|python3?",
    code: /^-[A-VYZa-z]*c/u,
    oneValue: /^-[WX]$/u,
    readsProgramFrom: "input",
    run: "python3 <name>.py",
  },
  {
    name: "Node",
    executable: /^node(?:js)?$/u,
    variable: "node(?:js)?",
    code: /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/u,
    oneValue: /^(?:-C|-r|--conditions|--import|--input-type|--require)$/u,
    readsProgramFrom: "input",
    run: "node <name>.mjs",
  },
  {
    name: "Perl",
    executable: /^perl[\d.]*$/u,
    variable: "perl",
    code: /^-(?![IMm])\w*[eE]/u,
    oneValue: /^-I$/u,
    readsProgramFrom: "input",
    run: "perl <name>.pl",
  },
  {
    name: "PowerShell",
    executable: /^(?:pwsh|powershell)(?:-preview)?$/iu,
    variable: "pwsh|powershell",
    code: /^-(?:c|command|commandwithargs|cwa)$/iu,
    codeTakesRest: true,
    file: /^-(?:f|file)$/iu,
    oneValue:
      /^-(?:configurationname|ep|ex|executionpolicy|inputformat|outputformat|version|windowstyle|workingdirectory)$/iu,
    readsProgramFrom: "input",
    run: "pwsh -File <name>.ps1",
  },
].map((language) => ({
  ...language,
  variable: new RegExp(
    `^(?:(?:harness|host|real|system|venv)_)?(?:${language.variable})(?:_?(?:bin|cmd|command|exe|interpreter))?$`,
    "iu",
  ),
}));
const ASSIGNMENT_RE = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=/u;
const DECLARATION_RE = /^(?:declare|export|local|readonly|typeset|-\w+)$/u;
const LOCAL_DECLARATION_RE = /^(?:declare|local|typeset)$/u;
const COMMAND_PREFIX_RE = /^(?:if|then|elif|else|do|while|until|time|coproc|!|\{)$/u;
const COMMAND_VARIABLE_RE = /^"?\$\{?([A-Za-z_]\w*)(?:\[[@*]\]|:?-[^}]*)?\}?"?$/u;
const ARRAY_REFERENCE_RE = /^"?\$\{([A-Za-z_]\w*)\[[@*]\](?::?\+"?\$\{\1\[[@*]\]\}"?)?\}"?$/u;
const OPTION_VALUE_RE = /^--?\w+=/u;
const DESCRIPTOR_FILE_RE = /^\/dev\/fd\/(\d+)$/u;
const REFERENCES_ONLY_RE = /^(?:\$\w+|\$\{[^}]*\}|\$\(\)|\s)+$/u;
const PRINTER_OPTION_RE = /^(?:-[neE]+|--|(?:%[bs]|\\n)+)$/u;
const INPUT_FILES = new Set(["-", "/dev/stdin"]);
const PRINTERS = new Set(["echo", "print", "printf"]);
const FILTERS = new Set(["cat", "envsubst", "sed", "tee", "tr"]);
const TEXT_TOOLS = new Set([...PRINTERS, ...FILTERS, "grep", "rg"]);
const INPUT_STORES = new Set(["mapfile", "read", "readarray"]);
const WRAPPERS = new Set(
  "builtin busybox command docker doas env exec find flock gtimeout kubectl nice nohup parallel podman setsid ssh stdbuf sudo timeout uv xargs".split(
    " ",
  ),
);

const MAX_ALTERNATIVES = 32;

const localKeyOf = (scope, name) => `${String(scope)}\0${name}`;
const nameOf = ({ text }) => text.slice(text.lastIndexOf("/") + 1).replace(/\.exe$/iu, "");

function languageOfName(word) {
  return LANGUAGES.find(({ executable }) => executable.test(nameOf(word)));
}

function languageOfVariable({ raw }) {
  const [, name] = COMMAND_VARIABLE_RE.exec(raw) ?? [];
  return name && LANGUAGES.find(({ variable }) => variable.test(name));
}

function listCommandWords(words) {
  const start = words.findIndex(
    ({ raw }) => !COMMAND_PREFIX_RE.test(raw) && !ASSIGNMENT_RE.test(raw),
  );
  return start < 0 ? [] : words.slice(start);
}

function findInterpreters(words) {
  const [first] = words;
  if (!first || TEXT_TOOLS.has(first.text)) return [];
  const isWrapped = WRAPPERS.has(nameOf(first));
  return words.flatMap((word, at) => {
    const isOptionValue = !isWrapped && words[at - 1]?.text.startsWith("-");
    const isCalledWithOptions = !isOptionValue && words[at + 1]?.text.startsWith("-");
    const language =
      ((at === 0 || isWrapped || isCalledWithOptions) && languageOfName(word)) ||
      ((at === 0 || isCalledWithOptions) && languageOfVariable(word));
    return language ? [{ language, args: words.slice(at + 1) }] : [];
  });
}

function inputWords({ inputs, pipedFrom }, descriptor = "0") {
  const own = inputs.filter((input) => input.descriptor === descriptor).map(({ word }) => word);
  if (own.length > 0) return own.slice(-1);
  return descriptor === "0" && pipedFrom ? outputWords(pipedFrom) : [];
}

function outputWords(command) {
  const [name, ...args] = command.words;
  if (PRINTERS.has(name?.text)) return args.filter(({ text }) => !PRINTER_OPTION_RE.test(text));
  return FILTERS.has(name?.text) ? inputWords(command) : [];
}

function printedWords({ substitutions }) {
  return substitutions.flatMap((commands) => {
    const consumed = new Set(commands.map(({ pipedFrom }) => pipedFrom));
    return commands.filter((command) => !consumed.has(command)).flatMap(outputWords);
  });
}

function fileWords(command, word) {
  if (INPUT_FILES.has(word.text)) return inputWords(command);
  const [, descriptor] = DESCRIPTOR_FILE_RE.exec(word.text) ?? [];
  if (descriptor) return inputWords(command, descriptor);
  return word.raw.startsWith("<(") ? printedWords(word) : [];
}

function readCodeOption({ language, args, at, command }) {
  const { text } = args[at];
  if (text.includes("\n") || OPTION_VALUE_RE.test(text)) {
    return { next: at + 1, programs: [args[at]] };
  }
  const next = language.codeTakesRest ? args.length : at + 2;
  const programs = args.slice(at + 1, next);
  return { next, programs: programs[0]?.text === "-" ? inputWords(command) : programs };
}

function readOption(call) {
  const { language, args, at, command } = call;
  const { text } = args[at];
  if (language.code?.test(text)) return readCodeOption(call);
  if (language.file?.test(text)) {
    return { next: at + 2, programs: args[at + 1] ? fileWords(command, args[at + 1]) : [] };
  }
  if (language.twoValues?.test(text)) return { next: at + 3 };
  return { next: at + (language.oneValue?.test(text) ? 2 : 1) };
}

function programWords({ language, args }, command) {
  const found = [];
  let hasProgram = false;
  let at = 0;
  while (at < args.length && /^-./u.test(args[at].text)) {
    const { next, programs } = readOption({ language, args, at, command });
    if (programs) {
      found.push(...programs);
      hasProgram = true;
    }
    at = next;
  }
  if (hasProgram) return found;
  const operand = args[at];
  if (language.readsProgramFrom === "argument") return operand ? [operand] : [];
  return operand ? fileWords(command, operand) : inputWords(command);
}

function readStoredValues(command) {
  const words = listCommandWords(command.words);
  const [first, option, name] = words;
  if (first?.text === "printf" && option?.text === "-v" && name) {
    return [
      {
        name: name.text,
        start: first.start,
        words: outputWords({ ...command, words: [first, ...words.slice(3)] }),
      },
    ];
  }
  const stored = INPUT_STORES.has(first?.text) ? inputWords(command) : [];
  const target = words.slice(1).findLast(({ raw }) => /^[A-Za-z_]\w*$/u.test(raw));
  return target && stored.length > 0
    ? [{ name: target.raw, start: first.start, words: stored }]
    : [];
}

function readAssignedValues({ words }) {
  const start = words.findIndex(({ raw }) => !COMMAND_PREFIX_RE.test(raw));
  const candidates = start < 0 ? [] : words.slice(start);
  const end = candidates.findIndex(
    ({ raw }) => !ASSIGNMENT_RE.test(raw) && !DECLARATION_RE.test(raw),
  );
  return candidates.slice(0, end < 0 ? undefined : end).flatMap((word) => {
    const [, name, append] = ASSIGNMENT_RE.exec(word.raw) ?? [];
    const { start: at, elements } = word;
    const isAppend = append === "+";
    return name ? [{ name, start: at, words: elements ?? [word], isAppend }] : [];
  });
}

function readLocalNames({ words, scope }) {
  const [first, ...rest] = listCommandWords(words);
  if (!LOCAL_DECLARATION_RE.test(first?.raw)) return [];
  const isGlobal = scope === FILE_SCOPE || rest.some(({ raw }) => /^-\w*g/u.test(raw));
  if (first.raw !== "local" && isGlobal) return [];
  return rest.flatMap(({ raw }) => /^\w+/u.exec(raw) ?? []).map((name) => localKeyOf(scope, name));
}

function readAssignments(commands) {
  const localKeys = new Set(commands.flatMap(readLocalNames));
  const values = commands.flatMap((command) =>
    [...readAssignedValues(command), ...readStoredValues(command)].map((value) => ({
      ...value,
      scope: command.scope,
      block: command.block,
      isLocal: localKeys.has(localKeyOf(command.scope, value.name)),
    })),
  );
  return Map.groupBy(
    values.sort((a, b) => a.start - b.start),
    ({ name }) => name,
  );
}

function listBlocks({ block }) {
  const blocks = [];
  for (let next = block; next; next = next.parent) blocks.push(next);
  return blocks;
}

function canReach(value, latest, use) {
  if (value.scope !== use.scope || latest.scope !== use.scope) return true;
  const blocks = listBlocks(use);
  const isReplaced = blocks.includes(latest.block);
  if (value.start < use.start) return !isReplaced;
  const isInLoop = (loop) => listBlocks(value).includes(loop);
  const isReplacedInLoop = (loop) => isReplaced && listBlocks(latest).includes(loop);
  return blocks.some((block) => block.isLoop && isInLoop(block) && !isReplacedInLoop(block));
}

function listValues(assignments, name, { scope }) {
  const all = assignments.get(name) ?? [];
  const isLocalHere = all.some((assigned) => assigned.isLocal && assigned.scope === scope);
  const values = [];
  for (const assigned of all) {
    if (assigned.scope !== scope && (assigned.isLocal || isLocalHere)) continue;
    const latest = values.at(-1);
    if (assigned.isAppend && latest) {
      const extended = values.filter(
        (value) => value === latest || canReach(value, latest, assigned),
      );
      for (const { words } of extended) words.push(...assigned.words);
    } else values.push({ ...assigned, words: [...assigned.words] });
  }
  return values;
}

function resolveVariable(assignments, name, use) {
  const values = listValues(assignments, name, use);
  const latest = values.findLast(({ start }) => start < use.start) ?? values.at(-1);
  const others = values.filter((value) => value !== latest && canReach(value, latest, use));
  return latest ? [latest, ...others] : [];
}

function expandArrays(words, { assignments, keepLongest }) {
  const alternatives = [];
  const expanded = words.map((word) => {
    const [, name] = ARRAY_REFERENCE_RE.exec(word.raw) ?? [];
    const [value, ...others] = name ? resolveVariable(assignments, name, word) : [];
    if (!value || languageOfVariable(word)) return [word];
    alternatives.push(...others.map((other) => ({ word, words: other.words })));
    return value.words;
  });
  const replace = (alternative) =>
    expanded.flatMap((value, at) => (words[at] === alternative.word ? alternative.words : value));
  return [expanded.flat(), ...keepLongest(alternatives).map(replace)];
}

function listLines({ text, variables, substitutions }) {
  const hasReferences = variables.length > 0 || substitutions.length > 0;
  return text
    .replace(ASSIGNMENT_RE, "")
    .replace(OPTION_VALUE_RE, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !(hasReferences && REFERENCES_ONLY_RE.test(line)));
}

function runSteps(first) {
  const pending = [first];
  let result;
  while (pending.length > 0) {
    const { done, value } = pending.at(-1).next(result);
    if (done) pending.pop();
    else pending.push(value);
    result = done ? value : undefined;
  }
  return result;
}

function createSizeComparison(assignments) {
  const sizes = new Map();
  function* measure(words) {
    let total = 0;
    for (const word of words) total += sizes.get(word.start) ?? (yield measureWord(word));
    return total;
  }
  function* pickLongest(values) {
    let [longest] = values;
    for (const value of values) {
      const size = yield measure(value.words);
      if (size > (yield measure(longest.words))) longest = value;
    }
    return longest;
  }
  function* measureWord(word) {
    sizes.set(word.start, 0);
    const used = [];
    for (const name of word.variables) {
      const longest = yield pickLongest(resolveVariable(assignments, name, word));
      used.push(longest?.words ?? []);
    }
    const partSize = yield measure([...used.flat(), ...printedWords(word)]);
    const size = listLines(word).length + partSize;
    sizes.set(word.start, size);
    return size;
  }
  const findLongest = (values) => runSteps(pickLongest(values));
  const keepLongest = (values) => {
    if (values.length <= MAX_ALTERNATIVES) return values;
    return values
      .map((value) => ({ value, size: runSteps(measure(value.words)) }))
      .sort((a, b) => b.size - a.size)
      .slice(0, MAX_ALTERNATIVES)
      .map(({ value }) => value);
  };
  return { findLongest, keepLongest };
}

function collectParts(words, choices, { assignments, findLongest, keepLongest }) {
  const parts = new Map();
  const alternatives = [];
  function* collect(word) {
    if (parts.has(word.start)) return;
    parts.set(word.start, word);
    for (const name of word.variables) {
      const values = resolveVariable(assignments, name, word);
      const chosen = values.find(({ start }) => choices.includes(start));
      const value = chosen ?? findLongest(values);
      if (!chosen) alternatives.push(values.filter((other) => other !== value));
      for (const part of value?.words ?? []) yield collect(part);
    }
    for (const part of printedWords(word)) yield collect(part);
  }
  for (const word of words) runSteps(collect(word));
  return { parts: [...parts.values()], alternatives: keepLongest(alternatives.flat()) };
}

function listProgramParts(words, values) {
  const queue = [[]];
  const seen = new Set();
  const programs = [];
  for (const choices of queue) {
    const { parts, alternatives } = collectParts(words, choices, values);
    programs.push(parts);
    for (const { start } of alternatives) {
      if (seen.has(start) || seen.size === MAX_ALTERNATIVES) continue;
      seen.add(start);
      queue.push([...choices, start]);
    }
  }
  return programs;
}

function listCalls(command, values) {
  return expandArrays(command.words, values).flatMap((words) => {
    const interpreters = findInterpreters(listCommandWords(words));
    return interpreters
      .map(({ language, args }) => ({ language, words: programWords({ language, args }, command) }))
      .filter((call) => call.words.length > 0)
      .slice(0, 1);
  });
}

function numberLines(text) {
  const lineNumbers = new Uint32Array(text.length);
  let line = 1;
  for (let at = 0; at < text.length; at += 1) {
    lineNumbers[at] = line;
    if (text[at] === "\n") line += 1;
  }
  return lineNumbers;
}

function createPartReader(text) {
  const parts = new Map();
  const lineNumbers = numberLines(text);
  return (word) => {
    const { start } = word;
    if (!parts.has(start)) {
      parts.set(start, { start, line: lineNumbers[start], lines: listLines(word) });
    }
    return parts.get(start);
  };
}

function createProgram({ file, readPart, language, words }) {
  const parts = words.map(readPart).filter(({ lines }) => lines.length > 0);
  if (parts.length === 0) return null;
  return { file, language, parts, lines: parts.flatMap(({ lines }) => lines) };
}

export function readPrograms({ path: file, content }) {
  if (kindOf(file, content) !== "shell") return [];
  const text = content.replaceAll("\r\n", "\n");
  const commands = parseShellCommands(text);
  const assignments = readAssignments(commands);
  const values = { assignments, ...createSizeComparison(assignments) };
  const readPart = createPartReader(text);
  const programs = new Map();
  for (const { language, words } of commands.flatMap((command) => listCalls(command, values))) {
    for (const parts of listProgramParts(words, values)) {
      const program = createProgram({ file, readPart, language, words: parts });
      if (program) programs.set(program.parts.map(({ start }) => start).join(), program);
    }
  }
  return [...programs.values()];
}
