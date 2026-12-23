import { parseShellCommands } from "./shell-commands.mjs";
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
  const isLocal = LOCAL_DECLARATION_RE.test(candidates[0]?.raw);
  return candidates.slice(0, end < 0 ? undefined : end).flatMap((word) => {
    const [, name, append] = ASSIGNMENT_RE.exec(word.raw) ?? [];
    const { start: at, elements } = word;
    const isAppend = append === "+";
    return name ? [{ name, start: at, words: elements ?? [word], isAppend, isLocal }] : [];
  });
}

function readAssignments(commands) {
  const values = commands.flatMap((command) =>
    [...readAssignedValues(command), ...readStoredValues(command)].map((value) => ({
      ...value,
      scope: command.scope,
    })),
  );
  return Map.groupBy(
    values.sort((a, b) => a.start - b.start),
    ({ name }) => name,
  );
}

function listValues(assignments, name, { scope }) {
  const all = assignments.get(name) ?? [];
  const isAssignedHere = all.some((assigned) => assigned.scope === scope);
  const values = [];
  for (const { start, words, isAppend, ...assigned } of all) {
    if (isAssignedHere && assigned.isLocal && assigned.scope !== scope) continue;
    if (isAppend && values.length > 0) values.at(-1).words.push(...words);
    else values.push({ start, words: [...words] });
  }
  return values;
}

function resolveVariable(assignments, name, use) {
  const values = listValues(assignments, name, use);
  const reaching = values.findLast(({ start }) => start < use.start) ?? values.at(-1);
  return {
    isAssigned: Boolean(reaching),
    words: reaching?.words ?? [],
    alternatives: values.filter((value) => value !== reaching).map(({ words }) => words),
  };
}

function expandArrays(words, assignments) {
  const alternatives = [];
  const expanded = words.map((word) => {
    const [, name] = ARRAY_REFERENCE_RE.exec(word.raw) ?? [];
    const value = name && resolveVariable(assignments, name, word);
    if (!value?.isAssigned || languageOfVariable(word)) return [word];
    alternatives.push(...value.alternatives.map((other) => ({ word, other })));
    return value.words;
  });
  const replace = ({ word, other }) =>
    expanded.flatMap((value, at) => (words[at] === word ? other : value));
  return [expanded.flat(), ...alternatives.map(replace)];
}

function collectParts(words, assignments) {
  const parts = new Map();
  const alternatives = [];
  const collect = (word) => {
    if (parts.has(word.start)) return;
    parts.set(word.start, word);
    for (const name of word.variables) {
      const value = resolveVariable(assignments, name, word);
      alternatives.push(...value.alternatives);
      value.words.forEach(collect);
    }
    printedWords(word).forEach(collect);
  };
  words.forEach(collect);
  return { parts: [...parts.values()], alternatives };
}

function listProgramParts(words, assignments) {
  const queue = [words];
  const seen = new Set();
  const programs = [];
  for (const program of queue) {
    const key = program.map(({ start }) => start).join();
    if (seen.has(key)) continue;
    seen.add(key);
    const { parts, alternatives } = collectParts(program, assignments);
    programs.push(parts);
    queue.push(...alternatives);
  }
  return programs;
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

function listCalls(command, assignments) {
  return expandArrays(command.words, assignments).flatMap((words) => {
    const interpreters = findInterpreters(listCommandWords(words));
    return interpreters
      .map(({ language, args }) => ({ language, words: programWords({ language, args }, command) }))
      .filter((call) => call.words.length > 0)
      .slice(0, 1);
  });
}

function createProgram({ file, text, language, words }) {
  const parts = words
    .map((word) => ({
      start: word.start,
      line: text.slice(0, word.start).split("\n").length,
      lines: listLines(word),
    }))
    .filter(({ lines }) => lines.length > 0);
  if (parts.length === 0) return null;
  return { file, language, parts, lines: parts.flatMap(({ lines }) => lines) };
}

export function readPrograms({ path: file, content }) {
  if (kindOf(file, content) !== "shell") return [];
  const text = content.replaceAll("\r\n", "\n");
  const commands = parseShellCommands(text);
  const assignments = readAssignments(commands);
  const programs = new Map();
  for (const { language, words } of commands.flatMap((command) =>
    listCalls(command, assignments),
  )) {
    for (const parts of listProgramParts(words, assignments)) {
      const program = createProgram({ file, text, language, words: parts });
      if (program) programs.set(program.parts.map(({ start }) => start).join(), program);
    }
  }
  return [...programs.values()];
}
