import {
  findOutputRoute,
  PIPE_OUTPUTS,
  ROUTES,
  redirectOutputs,
  toEarlierStage,
} from "./shell-outputs.mjs";
import { readShellScripts } from "./shell-sources.mjs";
import { PROCESS_SUBSTITUTION, parseShell } from "./shell-syntax.mjs";
import { SourceTextBuilder } from "./source-text.mjs";

const MAX_SCRIPT_NESTING = 5;
const RUNNER_FOLDERS = ["GITHUB_WORKSPACE", "RUNNER_TEMP"];
const HEREDOC_EXPANSION_RE =
  /\\(?<escaped>[$`\\])|\$\$|\$(?:(?<name>[A-Za-z_]\w*)|\{(?<braced>[A-Za-z_]\w*)\})/gu;
const ASSIGNMENT_RE = /^(?<name>\w+)(?:\[[^\]]*\])?\+?=/u;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const EVALUATORS = new Set(["iex", "invoke-expression"]);
const SOURCES = new Set(["source", "."]);
const DECLARATIONS = new Set(["declare", "export", "local", "readonly", "typeset"]);
const REMOTE_RUNNERS = new Set(["docker", "podman", "kubectl", "wsl"]);
const STANDARD_INPUTS = new Set(["-", "/dev/stdin"]);
const FILTER_OPERANDS = new Map(
  Object.entries({
    ...{ cat: 0, base64: 0, gunzip: 0, gzip: 0, zcat: 0 },
    ...{ envsubst: 1, grep: 1, jq: 1, sed: 1 },
    ...{ tr: 2, tee: Number.POSITIVE_INFINITY },
  }),
);
const WORD_WRITERS = new Set(["echo", "printf", "true", "false", ":"]);
const SHELL_OPTIONS = new Set(["o", "O", "rcfile", "init-file"]);
const SSH_OPTIONS = new Set("BbcDEeFIiJLlmOopQRSWw");
const INTERPRETERS = [
  { name: /^python[\d.]*$/u, valued: new Set("cmWX"), programs: new Set("cm") },
  {
    name: /^node$/u,
    valued: new Set(["e", "p", "r", "eval", "print", "require", "import"]),
    programs: new Set(["e", "p", "eval", "print"]),
  },
  { name: /^perl$/u, valued: new Set("eEIMm"), programs: new Set("eE") },
  { name: /^ruby$/u, valued: new Set("eIr"), programs: new Set("e") },
];

const keepAll = (trusted) => trusted;
const isShortFor = (name, option) => name.length > 1 && option.startsWith(name);

function afterEnv(trusted, options) {
  if (options.some(({ name }) => name === "i" || isShortFor(name, "ignore-environment"))) return [];
  const removed = options.filter(({ name }) => name === "u" || isShortFor(name, "unset"));
  return trusted.filter((name) => !removed.some(({ argument }) => argument === name));
}

function afterSudo(trusted, options) {
  const kept = options.filter(({ name }) => name === "E" || isShortFor(name, "preserve-env"));
  return trusted.filter((variable) =>
    kept.some(({ argument }) => argument === undefined || argument.split(",").includes(variable)),
  );
}

const WRAPPERS = new Map(
  Object.entries({
    sudo: {
      valued: [..."CDghpRrTtUu", "user", "group", "chdir", "host", "prompt"],
      trustAfter: afterSudo,
    },
    doas: { valued: [..."Cu"], trustAfter: () => [] },
    env: { valued: [..."Cu", "chdir", "unset"], trustAfter: afterEnv },
    exec: {
      valued: ["a"],
      trustAfter: (trusted, options) => (options.some(({ name }) => name === "c") ? [] : trusted),
    },
    nice: { valued: ["n", "adjustment"] },
    timeout: { valued: ["k", "s", "kill-after", "signal"], operands: 1 },
    stdbuf: { valued: [..."eio"] },
    command: {},
    builtin: {},
    nohup: {},
    setsid: {},
    busybox: {},
  }).map(([name, { valued = [], operands = 0, trustAfter = keepAll }]) => [
    name,
    { valued: new Set(valued), operands, trustAfter },
  ]),
);

const isOption = ({ text }) => text.startsWith("-") && text.length > 1;

export function readOptions(words, { start = 0, valued = new Set(), stopsAtOperand = false } = {}) {
  const options = [];
  const operands = [];
  let at = start;
  while (at < words.length && (isOption(words[at]) || !stopsAtOperand)) {
    const word = words[at];
    at += 1;
    if (word.text === "--") {
      if (!stopsAtOperand) return { options, operands: operands.concat(words.slice(at)) };
      break;
    }
    if (!isOption(word)) operands.push(word);
    else if (takesNextWord(pushOptions(options, word, valued), valued)) {
      options.at(-1).argument = words[at]?.text;
      at += 1;
    }
  }
  return { options, operands, next: Math.min(at, words.length) };
}

const takesNextWord = ({ name, argument }, valued) => valued.has(name) && argument === undefined;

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

function toCommandName(word) {
  const base = word.text.slice(word.text.lastIndexOf("/") + 1).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -".exe".length) : base;
}

const NO_ENVIRONMENT = { trusted: [], exported: [] };
const toChildShell = ({ exported }) => ({ trusted: exported, exported });

const changeEnvironment = ({ trusted, exported }, change) => ({
  trusted: change(trusted),
  exported: change(exported),
});

function forgetAssigned(environment, { text }) {
  const assigned = ASSIGNMENT_RE.exec(text)?.groups.name;
  return changeEnvironment(environment, (names) => names.filter((name) => name !== assigned));
}

function resolveCommand(words, environment) {
  let at = 0;
  let commandEnvironment = environment;
  while (at < words.length) {
    while (at < words.length && ASSIGNMENT_RE.test(words[at].text)) {
      commandEnvironment = forgetAssigned(commandEnvironment, words[at]);
      at += 1;
    }
    if (at >= words.length) break;
    const name = toCommandName(words[at]);
    const wrapper = WRAPPERS.get(name);
    if (!wrapper) return { name, args: words.slice(at + 1), environment: commandEnvironment };
    const { options, next } = readOptions(words, {
      start: at + 1,
      valued: wrapper.valued,
      stopsAtOperand: true,
    });
    commandEnvironment = changeEnvironment(commandEnvironment, (names) =>
      wrapper.trustAfter(names, options),
    );
    at = next + wrapper.operands;
    if (name === "env" && words[at]?.text === "-") {
      commandEnvironment = NO_ENVIRONMENT;
      at += 1;
    }
  }
  return { name: "", args: [], environment: commandEnvironment };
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

function skipPowerShellAssignments(words) {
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

function runsPowerShellInput(args) {
  const program = args.findIndex(({ text }) => /^-(?:c|co\w*|f|fi\w*|e|ec|en\w*)$/iu.test(text));
  if (program !== -1) return args[program + 1]?.text === "-";
  return args[0] === undefined || args[0].text.startsWith("-");
}

const INPUT_USES = { data: 0, program: 1, shell: 2 };
const OUTPUT_SOURCES = { none: 0, input: 1, any: 2 };
const createFlow = () => ({
  inputUse: INPUT_USES.data,
  isForwarded: false,
  outputSource: OUTPUT_SOURCES.none,
  isWrittenBeside: false,
  writtenTexts: [],
});
const joinFlows = (left, right) => ({
  inputUse: Math.max(left.inputUse, right.inputUse),
  isForwarded: left.isForwarded || right.isForwarded,
  outputSource: Math.max(left.outputSource, right.outputSource),
  isWrittenBeside: left.isWrittenBeside || right.isWrittenBeside,
  writtenTexts: addTexts(left.writtenTexts, right.writtenTexts),
});

function addTexts(texts, added) {
  for (const text of added) texts.push(text);
  return texts;
}

function forwardsInput({ name, args }) {
  if (!FILTER_OPERANDS.has(name)) return false;
  const operands = readOptions(args).operands.filter(({ text }) => !STANDARD_INPUTS.has(text));
  return operands.length <= FILTER_OPERANDS.get(name);
}

const isLiteral = ({ parts }) => parts.every(({ isQuoted }) => isQuoted !== undefined);

function findOutputSource({ name, args }, isForwarded) {
  if (!args.every(isLiteral)) return OUTPUT_SOURCES.any;
  if (WORD_WRITERS.has(name)) return OUTPUT_SOURCES.none;
  return isForwarded ? OUTPUT_SOURCES.input : OUTPUT_SOURCES.any;
}

function writeOutput(source, outputs) {
  const route = findOutputRoute(outputs);
  const isWrittenBeside = route === ROUTES.beside && source !== OUTPUT_SOURCES.none;
  const isPiped = route !== undefined && route !== ROUTES.beside;
  return { outputSource: isPiped ? source : OUTPUT_SOURCES.none, isWrittenBeside };
}

function readInputUse({ name, args }) {
  if (EVALUATORS.has(name)) return INPUT_USES.program;
  if (POWERSHELLS.has(name)) {
    return runsPowerShellInput(args) ? INPUT_USES.program : INPUT_USES.data;
  }
  if (SOURCES.has(name)) {
    return args[0]?.text === "/dev/stdin" ? INPUT_USES.shell : INPUT_USES.data;
  }
  if (name === "ssh") {
    return findRemoteWords(args).length === 0 ? INPUT_USES.shell : INPUT_USES.data;
  }
  if (SHELLS.has(name)) {
    const isRun = runsInput(args, { valued: SHELL_OPTIONS, programs: new Set("c"), always: "s" });
    return isRun ? INPUT_USES.shell : INPUT_USES.data;
  }
  const interpreter = INTERPRETERS.find((candidate) => candidate.name.test(name));
  return interpreter && runsInput(args, interpreter) ? INPUT_USES.program : INPUT_USES.data;
}

function runsInput(args, { valued, programs, always }) {
  const { options, next } = readOptions(args, { valued, stopsAtOperand: true });
  if (options.some((option) => programs.has(option.name))) return false;
  if (options.some((option) => option.name === always)) return true;
  return args[next] === undefined || STANDARD_INPUTS.has(args[next].text);
}

export const runsStandardInput = ({ inputUse = INPUT_USES.data }) => inputUse !== INPUT_USES.data;
export const canWriteDownload = ({ outputSource }) => outputSource !== OUTPUT_SOURCES.none;

function joinWords(words) {
  const built = new SourceTextBuilder();
  for (const [at, { parts, line, origin }] of words.entries()) {
    if (at > 0) built.add(" ", line);
    for (const part of parts) built.addFrom(origin, part.text, part.at);
  }
  return built.build();
}

function findRemoteWords(args) {
  const { next } = readOptions(args, { valued: SSH_OPTIONS, stopsAtOperand: true });
  return args.slice(next + 1);
}

function readProgramWords({ name, args }) {
  if (name === "eval") return args;
  if (name !== "trap" && !SHELLS.has(name)) return [];
  const valued = name === "trap" ? undefined : SHELL_OPTIONS;
  const { options, next } = readOptions(args, { valued, stopsAtOperand: true });
  const isProgram = name === "trap" || options.some((option) => option.name === "c");
  return isProgram ? args.slice(next, next + 1) : [];
}

function readScriptArguments(command, { isPowerShell }) {
  if (command.name === "ssh") {
    const remoteWords = findRemoteWords(command.args);
    return remoteWords.length === 0
      ? []
      : [{ source: joinWords(remoteWords), environment: NO_ENVIRONMENT, isPowerShell: false }];
  }
  const words = readProgramWords(command);
  if (words.length === 0) return [];
  const { name, environment } = command;
  const isChild = SHELLS.has(name);
  return [
    {
      source: joinWords(words),
      environment: isChild ? toChildShell(environment) : environment,
      isPowerShell: isPowerShell && !isChild,
    },
  ];
}

function findRemoteCommand(command) {
  if (!REMOTE_RUNNERS.has(command.name)) return command;
  const shellAt = command.args.findIndex((word) => SHELLS.has(toCommandName(word)));
  return shellAt === -1 ? command : resolveCommand(command.args.slice(shellAt), NO_ENVIRONMENT);
}

function collectFromParts(parts, context, collected) {
  for (const { list, argument } of parts) {
    if (list) collectList(list, { ...context, outputs: PIPE_OUTPUTS }, collected);
    else if (argument) collectFromParts(argument, context, collected);
  }
}

const isProcess = ({ list, text }) => list !== undefined && text === PROCESS_SUBSTITUTION;

function collectRedirect({ operator, target }, context, collected) {
  if (operator.startsWith("<") || !target.parts.some(isProcess)) {
    collectFromParts(target.parts, context, collected);
    return undefined;
  }
  let flow = createFlow();
  for (const { list } of target.parts) {
    if (list) flow = joinFlows(flow, collectList(list, { ...context }, collected));
  }
  if (flow.isForwarded || flow.inputUse === INPUT_USES.shell) return ROUTES.forwarded;
  if (flow.isWrittenBeside) return ROUTES.beside;
  return runsStandardInput(flow) || canWriteDownload(flow) ? ROUTES.changed : undefined;
}

function collectNested({ words = [], heredocs = [] }, context, collected) {
  for (const { parts } of words) collectFromParts(parts, context, collected);
  for (const { expansions } of heredocs) collectFromParts(expansions, context, collected);
}

function unexports(name, args) {
  return args.some(({ text }) => (name === "export" ? /^-\w*n/u : /^\+\w*x/u).test(text));
}

const exports = (name, args) => name === "export" || args.some(({ text }) => /^-\w*x/u.test(text));

function afterDeclaration(environment, { name, args }) {
  const { trusted, exported } = args.reduce(forgetAssigned, environment);
  const isNamed = (variable) => args.some(({ text }) => text === variable);
  if (unexports(name, args)) return { trusted, exported: exported.filter((it) => !isNamed(it)) };
  if (!exports(name, args)) return { trusted, exported };
  return { trusted, exported: trusted.filter((it) => exported.includes(it) || isNamed(it)) };
}

function afterCommand(environment, { name, args, words }) {
  if (name === "") return words.reduce(forgetAssigned, environment);
  if (DECLARATIONS.has(name)) return afterDeclaration(environment, { name, args });
  if (name !== "unset") return environment;
  return changeEnvironment(environment, (names) =>
    names.filter((known) => !args.some(({ text }) => text === known)),
  );
}

function collectCommand(stage, context, collected) {
  const { isPowerShell, environment } = context;
  const words = isPowerShell ? skipPowerShellAssignments(stage.words) : stage.words;
  Object.assign(stage, resolveCommand(words, environment), { trusted: environment.trusted });
  context.environment = afterCommand(environment, stage);
  const command = findRemoteCommand(stage);
  const scripts = readScriptArguments(command, context);
  if (scripts.length > 0) return collectScripts(scripts, context, collected);
  const { outputs } = context;
  const isForwarded = findOutputRoute(outputs) === ROUTES.forwarded && forwardsInput(command);
  return {
    inputUse: readInputUse(command),
    isForwarded,
    ...writeOutput(findOutputSource(command, isForwarded), outputs),
    writtenTexts: [],
  };
}

function expandHeredoc(body, trusted) {
  const built = new SourceTextBuilder();
  let start = 0;
  for (const { 0: found, index, groups } of body.text.matchAll(HEREDOC_EXPANSION_RE)) {
    const name = groups.name ?? groups.braced;
    const written = trusted.includes(name) ? name : groups.escaped;
    if (written === undefined) continue;
    built.addFrom(body, body.text.slice(start, index), start).addFrom(body, written, index);
    start = index + found.length;
  }
  return built.addFrom(body, body.text.slice(start), start).build();
}

function readInputTexts({ word, body, isExpanded }, { depth }, trusted) {
  if (word) return [{ source: joinWords([word]), depth }];
  if (!body) return [];
  return [{ source: isExpanded ? expandHeredoc(body, trusted) : body, depth }];
}

function sendTexts(texts, { inputUse, isForwarded, writtenTexts }, { outputs }, collected) {
  if (inputUse !== INPUT_USES.shell) {
    return isForwarded ? addTexts(texts, writtenTexts) : writtenTexts;
  }
  for (const { source, depth } of texts) {
    const script = { source, environment: NO_ENVIRONMENT, isPowerShell: false };
    const flow = collectScripts([script], { depth, outputs }, collected);
    addTexts(writtenTexts, flow.writtenTexts);
  }
  return writtenTexts;
}

function collectStage(stage, pipedTexts, context, collected) {
  collectNested(stage, context, collected);
  const { trusted } = context.environment;
  const isIsolated = stage.isSubshell || stage.isFunctionBody;
  const flow = stage.list
    ? collectList(stage.list, isIsolated ? { ...context } : context, collected)
    : collectCommand(stage, context, collected);
  const input = stage.inputs?.get("0");
  const texts = input ? readInputTexts(input, context, trusted) : pipedTexts;
  const writtenTexts = sendTexts(texts, flow, context, collected);
  if (!input) return { ...flow, writtenTexts };
  const outputSource = canWriteDownload(flow) ? OUTPUT_SOURCES.any : OUTPUT_SOURCES.none;
  const { isWrittenBeside } = flow;
  return { ...createFlow(), outputSource, isWrittenBeside, writtenTexts };
}

function collectPipeline(pipeline, context, collected) {
  const { outputs } = context;
  let flow = { inputUse: INPUT_USES.data, isForwarded: true };
  let outputSource = OUTPUT_SOURCES.input;
  let isWrittenBeside = false;
  let writtenTexts = [];
  for (const stage of pipeline) {
    const stageContext = pipeline.length > 1 ? { ...context } : context;
    const pipeOutputs = stage === pipeline.at(-1) ? outputs : toEarlierStage(outputs);
    stageContext.outputs = redirectOutputs(
      pipeOutputs,
      stage.redirects ?? [],
      (change, redirected) =>
        collectRedirect(change, { ...stageContext, outputs: redirected }, collected),
    );
    const stageFlow = collectStage(stage, writtenTexts, stageContext, collected);
    const { inputUse, isForwarded } = stageFlow;
    Object.assign(stage, { inputUse, outputSource: stageFlow.outputSource });
    if (stage.outputSource !== OUTPUT_SOURCES.input) outputSource = stage.outputSource;
    isWrittenBeside ||= stageFlow.isWrittenBeside;
    writtenTexts = stageFlow.writtenTexts;
    if (flow.isForwarded) flow = { inputUse: Math.max(flow.inputUse, inputUse), isForwarded };
  }
  context.outputs = outputs;
  collected.push(pipeline);
  if (isWrittenBeside) outputSource = OUTPUT_SOURCES.any;
  isWrittenBeside &&= [...outputs.values()].includes(ROUTES.beside);
  return { ...flow, outputSource, isWrittenBeside, writtenTexts };
}

function collectList(list, context, collected) {
  let flow = createFlow();
  for (const pipeline of list) {
    flow = joinFlows(flow, collectPipeline(pipeline, context, collected));
  }
  return flow;
}

function collectScripts(scripts, { depth, outputs }, collected) {
  let flow = createFlow();
  if (depth >= MAX_SCRIPT_NESTING) return { ...flow, ...writeOutput(OUTPUT_SOURCES.any, outputs) };
  for (const { source, environment, isPowerShell } of scripts) {
    const list = parseShell(source, { isPowerShell });
    const context = { environment, isPowerShell, depth: depth + 1, outputs };
    flow = joinFlows(flow, collectList(list, context, collected));
  }
  return flow;
}

export function readPipelines(text, rel) {
  const collected = [];
  const runnerEnvironment = { trusted: RUNNER_FOLDERS, exported: RUNNER_FOLDERS };
  const scripts = readShellScripts(text, rel).map(({ isRunnerStep, ...script }) => ({
    ...script,
    environment: isRunnerStep ? runnerEnvironment : NO_ENVIRONMENT,
  }));
  collectScripts(scripts, { depth: 0, outputs: PIPE_OUTPUTS }, collected);
  return collected;
}
