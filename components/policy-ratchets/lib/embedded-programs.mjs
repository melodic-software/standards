import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { parseShellCommands } from "./shell-commands.mjs";
import { kindOf } from "./suppression-scanner.mjs";

const LANGUAGES = [
  {
    name: "awk",
    executable: /^(?:[gmn]|original-)?awk$/u,
    variable: /^[gmn]?awk$/iu,
    code: /^(?:-e|--source)(?:=|$)/u,
    file: /^(?:-f|--file)$/u,
    oneValue: /^-[Fiv]$/u,
    readsProgramFrom: "argument",
    run: "awk -f <name>.awk",
  },
  {
    name: "jq",
    executable: /^jq$/u,
    variable: /^jq$/iu,
    file: /^(?:-[a-zA-Z]*f|--from-file)$/u,
    oneValue: /^(?:-L|--indent)$/u,
    twoValues: /^--(?:arg|argjson|rawfile|slurpfile)$/u,
    readsProgramFrom: "argument",
    run: "jq -f <name>.jq",
  },
  {
    name: "Python",
    executable: /^(?:python|pypy)[\d.]*$/u,
    variable: /^(?:py|python3?)$/iu,
    code: /^-[A-VYZa-z]*c/u,
    oneValue: /^-[WX]$/u,
    readsProgramFrom: "input",
    run: "python3 <name>.py",
  },
  {
    name: "Node",
    executable: /^node(?:js)?$/u,
    variable: /^node(?:js)?$/iu,
    code: /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/u,
    oneValue: /^(?:-C|-r|--conditions|--import|--require)$/u,
    readsProgramFrom: "input",
    run: "node <name>.mjs",
  },
  {
    name: "Perl",
    executable: /^perl[\d.]*$/u,
    variable: /^perl$/iu,
    code: /^-(?![IMm])\w*[eE]/u,
    readsProgramFrom: "input",
    run: "perl <name>.pl",
  },
  {
    name: "PowerShell",
    executable: /^(?:pwsh|powershell)(?:-preview)?$/iu,
    variable: /^(?:pwsh|powershell)$/iu,
    code: /^-(?:c|command|commandwithargs|cwa)$/iu,
    file: /^-(?:f|file)$/iu,
    oneValue:
      /^-(?:configurationname|ep|ex|executionpolicy|inputformat|outputformat|version|windowstyle|workingdirectory)$/iu,
    readsProgramFrom: "input",
    run: "pwsh -File <name>.ps1",
  },
];
const ASSIGNMENT_RE = /^([A-Za-z_]\w*)\+?=/u;
const DECLARATION_RE = /^(?:declare|export|local|readonly|typeset|then|do|else|\{|-\w+)$/u;
const COMMAND_VARIABLE_RE = /^"?\$\{?([A-Za-z_]\w*)(?:\[[@*]\]|:?-[^}]*)?\}?"?$/u;
const OPTION_VALUE_RE = /^--?\w+=/u;
const DESCRIPTOR_FILE_RE = /^\/dev\/fd\/(\d+)$/u;
const INPUT_FILES = new Set(["-", "/dev/stdin"]);
const PRINTERS = new Set(["echo", "print", "printf"]);
const FILTERS = new Set(["cat", "envsubst", "sed", "tee", "tr"]);
const TEXT_TOOLS = new Set([...PRINTERS, ...FILTERS, "grep", "rg"]);
const WORDLIKE_RE = /[\p{L}\d]/u;
const MIN_SHARED_PART = 0.5;

function languageOfName({ text }) {
  const name = text.slice(text.lastIndexOf("/") + 1).replace(/\.exe$/iu, "");
  return LANGUAGES.find(({ executable }) => executable.test(name));
}

function languageOfVariable({ raw }) {
  const parts = COMMAND_VARIABLE_RE.exec(raw)?.[1].split("_") ?? [];
  return LANGUAGES.find(({ variable }) => parts.some((part) => variable.test(part)));
}

function findInterpreter({ words }) {
  if (TEXT_TOOLS.has(words[0]?.text)) return null;
  for (const languageOf of [languageOfName, languageOfVariable]) {
    const at = words.findIndex((word) => languageOf(word));
    if (at >= 0) return { language: languageOf(words[at]), args: words.slice(at + 1) };
  }
  return null;
}

function inputWords({ inputs, pipedFrom }, descriptor = "0") {
  const own = inputs.filter((input) => input.descriptor === descriptor).map(({ word }) => word);
  if (own.length > 0) return own.slice(-1);
  return descriptor === "0" && pipedFrom ? outputWords(pipedFrom) : [];
}

function outputWords(command) {
  const [name, ...args] = command.words;
  if (PRINTERS.has(name?.text)) return args;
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

function readOption({ language, args, at, command }) {
  const { text } = args[at];
  if (language.code?.test(text)) {
    const isSeparate = !(text.includes("\n") || OPTION_VALUE_RE.test(text));
    const word = args[isSeparate ? at + 1 : at];
    const isInput = isSeparate && word?.text === "-";
    return { next: at + 2, programs: isInput ? inputWords(command) : [word].filter(Boolean) };
  }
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

function readAssignments(commands) {
  const values = new Map();
  const add = (name, word) => values.set(name, [...(values.get(name) ?? []), word]);
  for (const { words, inputs } of commands) {
    for (const word of words) {
      const [, name] = ASSIGNMENT_RE.exec(word.raw) ?? [];
      if (name) add(name, word);
      else if (!DECLARATION_RE.test(word.raw)) break;
    }
    if (words.some(({ raw }) => raw === "read") && inputs.length > 0) {
      add(words.findLast(({ raw }) => /^\w+$/u.test(raw)).raw, inputs.at(-1).word);
    }
  }
  return values;
}

function collectParts(word, assignments, parts) {
  if (parts.has(word.start)) return;
  parts.set(word.start, word);
  const referenced = word.variables.flatMap((name) => assignments.get(name) ?? []);
  for (const source of [...referenced, ...printedWords(word)]) {
    collectParts(source, assignments, parts);
  }
}

const listLines = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function readPrograms({ path: file, content }) {
  if (kindOf(file, content) !== "shell") return [];
  const text = content.replaceAll("\r\n", "\n");
  const commands = parseShellCommands(text);
  const assignments = readAssignments(commands);
  const programs = new Map();
  for (const command of commands) {
    const interpreter = findInterpreter(command);
    if (!interpreter) continue;
    const parts = new Map();
    for (const word of programWords(interpreter, command)) collectParts(word, assignments, parts);
    for (const [start, part] of parts) {
      programs.set(start, {
        file,
        language: interpreter.language,
        line: text.slice(0, start).split("\n").length,
        lines: listLines(part.text.replace(ASSIGNMENT_RE, "").replace(OPTION_VALUE_RE, "")),
      });
    }
  }
  return [...programs.values()];
}

const contentOf = ({ language, lines }) => `${language.name}\0${lines.join("\n")}`;
const placeOf = ({ language, file }) => `${language.name}\0${file}`;
const bySizeDescending = (a, b) => b.lines.length - a.lines.length;

function createMatching(headPrograms, basePrograms) {
  const baseByHead = new Map();
  const freeBases = new Set(basePrograms);
  const pair = (head, base) => {
    baseByHead.set(head, base);
    freeBases.delete(base);
  };
  const listUnmatched = () => headPrograms.filter((head) => !baseByHead.has(head));
  return { baseByHead, freeBases, pair, listUnmatched };
}

function pairByKey({ freeBases, pair, listUnmatched }, keyOf) {
  const basesByKey = Map.groupBy([...freeBases].sort(bySizeDescending), keyOf);
  for (const head of listUnmatched().sort(bySizeDescending)) {
    const base = basesByKey.get(keyOf(head))?.shift();
    if (base) pair(head, base);
  }
}

const listWordLines = ({ lines }) => lines.filter((line) => WORDLIKE_RE.test(line));

function countSharedLines(head, base) {
  const available = new Map();
  for (const line of base.lines) available.set(line, (available.get(line) ?? 0) + 1);
  return listWordLines(head).filter((line) => {
    const count = available.get(line) ?? 0;
    available.set(line, count - 1);
    return count > 0;
  }).length;
}

function pairBySharedLines({ baseByHead, freeBases, pair, listUnmatched }) {
  const candidates = listUnmatched().flatMap((head) => {
    const minShared = Math.max(listWordLines(head).length * MIN_SHARED_PART, 1);
    return [...freeBases]
      .filter(({ language }) => language === head.language)
      .map((base) => ({ head, base, shared: countSharedLines(head, base) }))
      .filter(({ shared }) => shared >= minShared);
  });
  for (const { head, base } of candidates.sort((a, b) => b.shared - a.shared)) {
    if (!baseByHead.has(head) && freeBases.has(base)) pair(head, base);
  }
}

function matchPrograms(headPrograms, basePrograms) {
  const matching = createMatching(headPrograms, basePrograms);
  pairByKey(matching, (program) => `${contentOf(program)}\0${program.file}`);
  pairByKey(matching, contentOf);
  pairBySharedLines(matching);
  pairByKey(matching, placeOf);
  return matching.baseByHead;
}

function describeProblem({ language, lines }, base, maxLines) {
  const size = `${String(lines.length)} non-empty lines (max ${String(maxLines)})`;
  if (!base) return `this shell script embeds a new ${language.name} program of ${size}.`;
  return `the embedded ${language.name} program grew from ${String(base.lines.length)} to ${size}.`;
}

function describeRemedy({ run }) {
  return `Fix: move the whole program to its own file beside this script and run it from there (${run}), so that its linter and the comment lint read it. Not a fix: longer lines, the program in several quoted parts or in a variable, or a higher maxEmbeddedProgramLines.`;
}

export function evaluateEmbeddedPrograms(
  changes,
  maxLines = DEFAULT_RATCHETS.maxEmbeddedProgramLines,
) {
  if (!changes) return [];
  const headPrograms = changes.files.flatMap(readPrograms);
  const isOverCap = ({ lines }) => lines.length > maxLines;
  if (!headPrograms.some(isOverCap)) return [];
  const baseByHead = matchPrograms(headPrograms, changes.baseFiles.flatMap(readPrograms));
  return headPrograms.filter(isOverCap).flatMap((program) => {
    const base = baseByHead.get(program);
    if (base && program.lines.length <= base.lines.length) return [];
    return [
      {
        rule: "max-embedded-program-lines",
        file: program.file,
        line: program.line,
        actual: program.lines.length,
        message: `${describeProblem(program, base, maxLines)} ${describeRemedy(program.language)}`,
      },
    ];
  });
}
