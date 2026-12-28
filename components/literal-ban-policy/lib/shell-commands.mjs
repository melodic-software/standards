import { joinWords, readOptions } from "./shell-arguments.mjs";
import {
  afterCommand,
  INPUT_USES,
  NO_ENVIRONMENT,
  readInputUse,
  readScriptArguments,
  resolveCommand,
  STANDARD_INPUTS,
  WORD_WRITERS,
} from "./shell-launchers.mjs";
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

export { DOWNLOADERS } from "./shell-launchers.mjs";
export { readOptions };

const MAX_SCRIPT_NESTING = 5;
const RUNNER_FOLDERS = ["GITHUB_WORKSPACE", "RUNNER_TEMP"];
const HEREDOC_EXPANSION_RE =
  /\\(?<escaped>[$`\\])|\$\$|\$(?:(?<name>[A-Za-z_]\w*)|\{(?<braced>[A-Za-z_]\w*)\})/gu;
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FILTER_OPERANDS = new Map(
  Object.entries({
    ...{ cat: 0, base64: 0, gunzip: 0, gzip: 0, zcat: 0 },
    ...{ envsubst: 1, grep: 1, jq: 1, sed: 1 },
    ...{ tr: 2, tee: Number.POSITIVE_INFINITY },
  }),
);
const isLiteral = ({ parts }) => parts.every(({ isQuoted }) => isQuoted !== undefined);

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

export function forwardsInput({ name, args, readsArguments }) {
  if (readsArguments || !FILTER_OPERANDS.has(name)) return false;
  const operands = readOptions(args).operands.filter(({ text }) => !STANDARD_INPUTS.has(text));
  return operands.length <= FILTER_OPERANDS.get(name);
}

function findOutputSource({ name, args, readsArguments }, isForwarded) {
  if (readsArguments || !args.every(isLiteral)) return OUTPUT_SOURCES.any;
  if (WORD_WRITERS.has(name)) return OUTPUT_SOURCES.none;
  return isForwarded ? OUTPUT_SOURCES.input : OUTPUT_SOURCES.any;
}

function writeOutput(source, outputs) {
  const route = findOutputRoute(outputs);
  const isWrittenBeside = route === ROUTES.beside && source !== OUTPUT_SOURCES.none;
  const isPiped = route !== undefined && route !== ROUTES.beside;
  return { outputSource: isPiped ? source : OUTPUT_SOURCES.none, isWrittenBeside };
}

export const runsStandardInput = ({ inputUse = INPUT_USES.data }) => inputUse !== INPUT_USES.data;
export const canWriteDownload = ({ outputSource }) => outputSource !== OUTPUT_SOURCES.none;

function collectFindActions({ args, environment, trusted }, context, collected) {
  let start;
  for (const [at, { text }] of args.entries()) {
    if (start === undefined) {
      if (FIND_ACTIONS.has(text)) start = at + 1;
      continue;
    }
    if (text !== ";" && text !== "+") continue;
    if (at > start) {
      const words = args.slice(start, at);
      const action = { words, line: words[0].line, endLine: words.at(-1).line };
      collectCommand(action, { ...context, environment, isPowerShell: false }, collected, trusted);
      collected.push([action]);
    }
    start = undefined;
  }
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

function collectCommand(command, context, collected, trusted = context.environment.trusted) {
  const { isPowerShell, environment } = context;
  Object.assign(command, resolveCommand(command.words, context), { isPowerShell, trusted });
  if (!command.isRemote) context.environment = afterCommand(environment, command);
  if (command.name === "find") collectFindActions(command, context, collected);
  const scripts = readScriptArguments(command, context);
  if (scripts.length > 0) {
    const flow = collectScripts(scripts, context, collected);
    if (!command.readsArguments) return flow;
    return { ...flow, inputUse: INPUT_USES.data, isForwarded: false };
  }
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
