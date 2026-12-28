import { canWriteDownload, readOptions, runsStandardInput } from "./shell-commands.mjs";

const GIT_OPTIONS = new Set([
  ...["C", "c", "git-dir", "work-tree", "namespace", "super-prefix", "config-env", "attr-source"],
]);
const PUSH_OPTIONS = new Set([
  ...["o", "push-option", "repo", "receive-pack", "exec", "recurse-submodules"],
]);
const FULL_SHA_RE = /^[0-9a-f]{40}$/iu;
const NAME_RE = /^[A-Za-z_]\w*$/u;
const LEASE_OPTION = "force-with-lease";
const SHORTEST_LEASE_OPTION = "force-w";
const PINNED_VARIABLE = "\0";
const OTHER_VALUE = "\x01";
const DOWNLOADERS = new Set([
  ...["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"],
]);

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

function findUnpinnedForces({ name, args }) {
  if (name !== "git") return [];
  const { next } = readOptions(args, { valued: GIT_OPTIONS, stopsAtOperand: true });
  if (args[next]?.text !== "push") return [];
  const { options, operands } = readOptions(args, { start: next + 1, valued: PUSH_OPTIONS });
  const leases = options.filter(isLease);
  return [
    ...leases.map(({ word }) => word).filter((word) => !isPinnedLease(word)),
    ...operands.filter(({ text }) => text.startsWith("+")),
  ];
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

function findDownloadAfter(download, stage) {
  if (!canWriteDownload(stage)) return undefined;
  if (download) return download;
  if (!stage.list) return DOWNLOADERS.has(stage.name) ? stage : undefined;
  for (const pipeline of stage.list) {
    let found;
    for (const nested of pipeline) found = findDownloadAfter(found, nested);
    if (found) return found;
  }
  return undefined;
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
    return findWords(command).map(({ line }) => ({ line, startLine, endLine }));
  });

export const SHELL_ANALYZERS = Object.freeze({
  "git-push-unpinned-force": {
    mention: /push/u,
    findInPipeline: inEachCommand(findUnpinnedForces),
  },
  "remote-script-pipe-shell": {
    mention: new RegExp([...DOWNLOADERS].join("|"), "iu"),
    findInPipeline: findPipedDownloads,
  },
  "rm-unguarded-variable-path": {
    mention: /rm/iu,
    findInPipeline: inEachCommand(findUnguardedDeletes),
  },
});
