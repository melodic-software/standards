import {
  canWriteDownload,
  DOWNLOADERS,
  forwardsInput,
  readOptions,
  runsStandardInput,
} from "./shell-commands.mjs";
import { findOutputRoute, PIPE_OUTPUTS, ROUTES, redirectOutputs } from "./shell-outputs.mjs";

const GIT_OPTIONS = new Set([
  ...["C", "c", "git-dir", "work-tree", "namespace", "super-prefix", "config-env", "attr-source"],
]);
const PUSH_OPTIONS = new Set([
  ...["o", "push-option", "repo", "receive-pack", "exec", "recurse-submodules"],
]);
const MESSAGE_OPTIONS = ["m", "F", "message", "file", "cleanup"];
const COMMIT_OPTIONS = new Set([
  ...MESSAGE_OPTIONS,
  ..."Cct",
  ...["reuse-message", "reedit-message", "template", "author", "date"],
  ...["fixup", "squash", "trailer", "pathspec-from-file"],
]);
const GIT_SUBCOMMAND_OPTIONS = new Map([
  ["commit", COMMIT_OPTIONS],
  ["merge", new Set([...MESSAGE_OPTIONS, ..."sX", "strategy", "strategy-option"])],
  ["push", PUSH_OPTIONS],
]);
const GH_OPTIONS = new Set(["R", "repo", "hostname"]);
const ISSUE_OPTIONS = new Set([
  ...GH_OPTIONS,
  ..."abFlmpTt",
  ...["assignee", "body", "body-file", "label", "milestone", "project"],
  ...["template", "title", "type", "recover"],
]);
const PKILL_OPTIONS = new Set([
  ..."PuUGgstFOqr",
  ...["parent", "euid", "uid", "group", "pgroup", "session", "terminal"],
  ...["pidfile", "signal", "ns", "nslist", "older", "queue", "runstates", "cgroup"],
]);
const PKILL_SIGNAL_RE = /^-(?:\$.*|[A-Z]{2,}|SIG.+|\d+)$/su;
const BRACKET_PREFIX_RE = /^\[[A-Za-z0-9_-]+\]/u;
const POWERSHELL_HOOK_RE = /^\$env:LEFTHOOK ?= ?0$/iu;
const HOOK_SETTING_RE = /(?:^|\\n)LEFTHOOK=0(?:\\n|$)/mu;
const ACTIONS_ENV_RE = /^\$\{\{\s*github\.env\s*\}\}$/iu;
const SHELL_ENV_RE = /^\$(?:GITHUB_ENV|\{GITHUB_ENV(?::?\?[^}]*)?\})$/u;
const POWERSHELL_ENV_RE = /^\$(?:env:GITHUB_ENV|\{env:GITHUB_ENV\})$/iu;
const ENV_WRITERS = new Set(["tee", "tee-object", "ac", "add-content", "set-content", "out-file"]);
const TEXT_WRITERS = new Set(["echo", "printf", "write-output"]);
const FULL_SHA_RE = /^[0-9a-f]{40}$/iu;
const NAME_RE = /^[A-Za-z_]\w*$/u;
const LEASE_OPTION = "force-with-lease";
const SHORTEST_LEASE_OPTION = "force-w";
const PINNED_VARIABLE = "\0";
const OTHER_VALUE = "\x01";

const START = "nothing written";
const EMPTIED = "only empty variables";
const ROOT = "only slashes";
const EMPTIED_ROOT = "only slashes and empty variables";
const SAFE = "a written name";
const DANGEROUS = "another folder";

const afterEmpty = (state) => ({ [START]: EMPTIED, [ROOT]: EMPTIED_ROOT })[state] ?? state;
const afterValue = (state) => (state === DANGEROUS ? DANGEROUS : SAFE);

function afterText(state, { text, isQuoted }) {
  if (text === "" || state === SAFE || state === DANGEROUS) return state;
  const rest = text.replace(/^\/+/u, "");
  const hasSlash = rest.length < text.length;
  const isEmptied = state === EMPTIED || state === EMPTIED_ROOT;
  if (!isEmptied) return rest === "" ? ROOT : SAFE;
  const isGlob = !isQuoted && /^[*?[]/u.test(rest);
  if (isGlob || hasSlash) return DANGEROUS;
  return SAFE;
}

function afterVariable(states, { name, operator = "", argument = [] }, filled) {
  const values = states.map(afterValue);
  const empties = states.map(afterEmpty);
  const isFilled = filled.includes(name);
  const readArgument = (known = filled) => afterParts(states, argument, known);
  if (operator === ":+") {
    const replaced = readArgument([...filled, name]);
    return isFilled ? replaced : [...empties, ...replaced];
  }
  if (operator === "+") return [...empties, ...readArgument()];
  if (operator === ":?" || (isFilled && /^(?::?[-=?])?$/u.test(operator))) return values;
  if (operator === ":-" || operator === ":=") return [...values, ...readArgument().map(afterEmpty)];
  if (operator === "-" || operator === "=") {
    return [...values, ...empties, ...readArgument().map(afterEmpty)];
  }
  return [...values, ...empties];
}

function afterPart(states, part, filled) {
  if (part.isHidden) return states;
  if (part.list) return [...states.map(afterValue), ...states.map(afterEmpty)];
  if (part.isValue || part.isExpression) return states.map(afterValue);
  if (part.name !== undefined) return afterVariable(states, part, filled);
  return states.map((state) => afterText(state, part));
}

function afterParts(start, parts, filled) {
  let states = start;
  for (const part of parts) states = [...new Set(afterPart(states, part, filled))];
  return states;
}

function canLeaveItsFolder({ parts }, filled) {
  const states = afterParts([START], parts, filled);
  return states.includes(DANGEROUS) || states.includes(EMPTIED_ROOT);
}

function isRecursive({ name }) {
  return name === "r" || name === "R" || (name.length > 1 && "recursive".startsWith(name));
}

function findUnguardedDeletes({ name, args, trusted }) {
  if (name !== "rm") return [];
  const { options, operands } = readOptions(args);
  if (!options.some(isRecursive)) return [];
  return operands.filter((word) => canLeaveItsFolder(word, trusted));
}

function toLeaseText({ name, operator = "", text, isHidden, isQuoted }) {
  if (isHidden) return "";
  if (isQuoted !== undefined) return text;
  const isPinned = NAME_RE.test(name ?? "") && (operator === "" || operator === ":?");
  return isPinned ? PINNED_VARIABLE : OTHER_VALUE;
}

function isPinnedLease({ parts }) {
  const lease = parts.map(toLeaseText).join("");
  const value = lease.slice(lease.indexOf("=") + 1);
  const colon = value.indexOf(":");
  const expected = value.slice(colon + 1);
  return colon > 0 && (expected === PINNED_VARIABLE || FULL_SHA_RE.test(expected));
}

const isLease = ({ name }) =>
  name.startsWith(SHORTEST_LEASE_OPTION) && LEASE_OPTION.startsWith(name);

const isShort = ({ name, word }, flag) => name === flag && !word.text.startsWith("--");

function readSubcommand(args, valued, start = 0) {
  const { next, options, endOfOptions } = readOptions(args, {
    start,
    valued,
    stopsAtOperand: true,
  });
  return { options, name: endOfOptions ? undefined : args[next]?.text, next: next + 1 };
}

function readPush({ name, args }) {
  if (name !== "git") return;
  const subcommand = readSubcommand(args, GIT_OPTIONS);
  if (subcommand.name === "push") {
    return readOptions(args, { start: subcommand.next, valued: PUSH_OPTIONS });
  }
}

function findUnpinnedForces(command) {
  const push = readPush(command);
  if (!push) return [];
  const { options, operands } = push;
  const leases = options.filter(isLease);
  return [
    ...leases.map(({ word }) => word).filter((word) => !isPinnedLease(word)),
    ...operands.filter(({ text }) => text.startsWith("+")),
  ];
}

function forcesPush(command) {
  return readPush(command)?.options.some(
    (option) => option.word.text === "--force" || isShort(option, "f"),
  );
}

const skipsVerification = ({ word }) => word.text === "--no-verify";

function isEnvironmentFile({ text, parts }, isPowerShell) {
  if (ACTIONS_ENV_RE.test(text)) return parts.some((part) => part.isExpression);
  const target = isPowerShell ? POWERSHELL_ENV_RE : SHELL_ENV_RE;
  return target.test(text) && parts.some((part) => part.name);
}

const ENV_OUTPUT = Symbol("GITHUB_ENV");
const hookOutputs = new WeakMap();

function hasHookSetting({ words, isPowerShell }) {
  return words.some(({ text, parts }) => {
    if (HOOK_SETTING_RE.test(text)) return true;
    if (!isPowerShell) return false;
    if (parts.some(({ list }) => list?.some((pipeline) => hookOutputs.has(pipeline)))) return true;
    const array = parts.some((part) => !part.isQuoted && part.text === ",");
    return array && text.split(",").some((value) => HOOK_SETTING_RE.test(value));
  });
}

function bypassesHooks(command) {
  const { assignments, words, isPowerShell, name, args } = command;
  if (assignments.includes("LEFTHOOK=0")) return true;
  if (
    isPowerShell &&
    words[0]?.parts[0]?.name &&
    POWERSHELL_HOOK_RE.test(words.map(({ text }) => text).join(" "))
  ) {
    return true;
  }
  if (name !== "git") return false;
  const subcommand = readSubcommand(args, GIT_OPTIONS);
  if (subcommand.options.some(skipsVerification)) return true;
  if (!subcommand.name) return false;
  const valued = GIT_SUBCOMMAND_OPTIONS.get(subcommand.name);
  return readOptions(args, { start: subcommand.next, valued }).options.some(skipsVerification);
}

function hookOutput(stage, piped) {
  const { list, name, isPowerShell } = stage;
  if (list) {
    for (const pipeline of list) {
      const source = hookOutputs.get(pipeline);
      if (source) return source;
    }
    return undefined;
  }
  if ((isPowerShell || TEXT_WRITERS.has(name) || ENV_WRITERS.has(name)) && hasHookSetting(stage)) {
    return stage;
  }
  if (!ENV_WRITERS.has(name) && !forwardsInput(stage)) return undefined;
  const input = stage.inputs?.get("0");
  if (!input) return piped;
  return HOOK_SETTING_RE.test(input.word?.text ?? input.body?.text ?? "") ? stage : undefined;
}

function findHookBypasses(pipeline) {
  const findings = [];
  let piped;
  for (const stage of pipeline) {
    const isEnv = (word) => isEnvironmentFile(word, stage.isPowerShell);
    const source = hookOutput(stage, piped);
    const route = findOutputRoute(
      redirectOutputs(PIPE_OUTPUTS, stage.redirects ?? [], ({ operator, target }) =>
        !operator.startsWith("<") && isEnv(target) ? ENV_OUTPUT : undefined,
      ),
    );
    const writer = ENV_WRITERS.has(stage.name) && stage.args.some(isEnv);
    if ((!stage.list && bypassesHooks(stage)) || (source && (writer || route === ENV_OUTPUT))) {
      const { line, endLine } = stage.list ? source : stage;
      findings.push({ line, startLine: line, endLine });
    }
    piped = route === ROUTES.forwarded ? source : undefined;
  }
  if (piped) hookOutputs.set(pipeline, piped);
  return findings;
}

function readGhCreate({ name, args }, resource) {
  if (name !== "gh") return;
  const group = readSubcommand(args, GH_OPTIONS);
  if (group.name !== resource) return;
  const action = readSubcommand(args, GH_OPTIONS, group.next);
  if (action.name === "create") return action;
}

function hasBracketPrefix(command) {
  const create = readGhCreate(command, "issue");
  if (!create) return false;
  const { options } = readOptions(command.args, { start: create.next, valued: ISSUE_OPTIONS });
  return options.some((option) => {
    if (option.name !== "title" && !isShort(option, "t")) return false;
    const { word, argument } = option;
    return BRACKET_PREFIX_RE.test(word.text.startsWith("-t=") ? argument.slice(1) : argument);
  });
}

function killsByName({ name, args }) {
  if (name === "killall") return true;
  if (name !== "pkill") return false;
  const { options } = readOptions(args, { valued: PKILL_OPTIONS, skip: PKILL_SIGNAL_RE });
  return !options.some((option) => {
    if (!option.argument) return false;
    if (option.name === "parent") return true;
    if (!isShort(option, "P")) return false;
    return option.argumentWord !== undefined || /^[\d$]/u.test(option.argument);
  });
}

function findInputRunner(stage) {
  if (!stage.list) return runsStandardInput(stage) ? stage : undefined;
  for (const pipeline of stage.list) {
    for (const nested of pipeline) {
      const found = findInputRunner(nested);
      if (found) return found;
    }
  }
  return undefined;
}

function findDownloadInList(list) {
  for (const pipeline of list) {
    let found;
    for (const nested of pipeline) found = findDownloadAfter(found, nested);
    if (found) return found;
  }
  return undefined;
}

function findPowerShellDownload(words) {
  for (const { parts } of words) {
    for (const { list } of parts) {
      if (!list) continue;
      const found = findDownloadInList(list);
      if (found) return found;
    }
  }
  return undefined;
}

function findDownloadAfter(download, stage) {
  if (!canWriteDownload(stage)) return undefined;
  if (download) return download;
  if (DOWNLOADERS.has(stage.name)) return stage;
  if (stage.list) {
    const found = findDownloadInList(stage.list);
    if (found) return found;
  }
  return stage.isPowerShell ? findPowerShellDownload(stage.words) : undefined;
}

function findPipedDownloads(pipeline) {
  if (pipeline.length < 2) return [];
  let download;
  for (const stage of pipeline) {
    if (download && runsStandardInput(stage)) {
      const { line } = download;
      return [{ line, startLine: line, endLine: findInputRunner(stage).endLine }];
    }
    download = findDownloadAfter(download, stage);
  }
  return [];
}

const inEachCommand = (findWords) => (pipeline) =>
  pipeline.flatMap((command) => {
    if (command.list) return [];
    const { line: startLine, endLine } = command;
    const words = findWords(command);
    return words.map(({ line }) => ({ line, startLine, endLine }));
  });

const commandRule = (mention, matches) => ({
  mention,
  findInPipeline: inEachCommand((command) => (matches(command) ? [command] : [])),
});

export const SHELL_ANALYZERS = Object.freeze({
  "adhoc-gh-label-create": commandRule(/label/u, (command) => readGhCreate(command, "label")),
  "broad-process-kill": commandRule(/pkill|killall/iu, killsByName),
  "git-no-verify-in-automation": {
    mention: /verify|lefthook/iu,
    findInPipeline: findHookBypasses,
  },
  "git-push-unpinned-force": {
    mention: /push/u,
    findInPipeline: inEachCommand(findUnpinnedForces),
  },
  "issue-title-bracket-prefix": commandRule(/issue/u, hasBracketPrefix),
  "raw-git-push-force": commandRule(/push/u, forcesPush),
  "remote-script-pipe-shell": {
    mention: new RegExp([...DOWNLOADERS].join("|"), "iu"),
    findInPipeline: findPipedDownloads,
  },
  "rm-unguarded-variable-path": {
    mention: /rm/iu,
    findInPipeline: inEachCommand(findUnguardedDeletes),
  },
});
