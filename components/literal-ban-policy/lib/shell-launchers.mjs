import {
  EVALUATORS,
  isOption,
  isShortFor,
  joinWords,
  optionSource,
  powerShellProgram,
  readOptions,
  skipPowerShellAssignments,
} from "./shell-arguments.mjs";
import { sliceSource } from "./source-text.mjs";

const ASSIGNMENT_RE = /^(?<name>\w+)(?:\[[^\]]*\])?\+?=/u;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
export const DOWNLOADERS = new Set([
  ...["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"],
]);
const SOURCES = new Set(["source", "."]);
const DECLARATIONS = new Set(["declare", "export", "local", "readonly", "typeset"]);
const CONTAINER_GLOBALS = new Set([
  ..."Hcl",
  ...["context", "host", "config", "connection", "url", "log-level"],
  ...["tlskey", "tlscert", "tlscacert"],
]);
const CONTAINER_OPTIONS = new Set([
  ...CONTAINER_GLOBALS,
  ..."aehmpuvw",
  ...["attach", "detach-keys", "env", "env-file", "env-from-file", "user", "workdir", "name"],
  ...["add-host", "annotation", "cap-add", "cap-drop", "cgroup-parent", "cgroupns", "cidfile"],
  ...["cpu-count", "cpu-percent", "cpu-period", "cpu-quota", "cpu-rt-period", "cpu-rt-runtime"],
  ...["cpu-shares", "cpus", "cpuset-cpus", "cpuset-mems", "blkio-weight", "blkio-weight-device"],
  ...["device", "device-cgroup-rule", "device-read-bps", "device-read-iops", "device-write-bps"],
  ...["device-write-iops", "dns", "dns-option", "dns-search", "domainname", "entrypoint", "expose"],
  ...["gpus", "group-add", "health-cmd", "health-interval", "health-retries", "health-timeout"],
  ...["health-start-interval", "health-start-period", "hostname", "index", "io-maxbandwidth"],
  ...["io-maxiops", "ip", "ip6", "ipc", "isolation", "label", "label-file", "link"],
  "link-local-ip",
  ...["log-driver", "log-opt", "mac-address", "memory", "memory-reservation", "memory-swap"],
  ...["memory-swappiness", "mount", "net", "network", "network-alias", "oom-score-adj", "pid"],
  ...["pids-limit", "platform", "pod", "publish", "pull", "restart", "runtime", "security-opt"],
  ...["shm-size", "stop-signal", "stop-timeout", "storage-opt", "sysctl", "tmpfs", "ulimit"],
  ...["umask", "userns", "uts", "volume", "volume-driver", "volumes-from"],
]);
const PODMAN_EXEC_OPTIONS = new Set([...CONTAINER_OPTIONS].filter((name) => name !== "l"));
const REMOTE_FLAGS = new Set([
  ..."DdiltPqT",
  ...["debug", "tls", "tlsverify", "compatibility", "all-resources", "stdin", "command"],
  ...["detach", "interactive", "tty", "no-tty", "rm", "init", "privileged", "read-only", "quiet"],
  ...["publish-all", "no-healthcheck", "oom-kill-disable", "sig-proxy", "use-api-socket"],
  ...["build", "no-deps", "no-recreate", "quiet-build", "quiet-pull", "remove-orphans"],
  ...["service-ports", "use-aliases", "dry-run", "replace", "latest"],
]);
const COMPOSE_OPTIONS = new Set([
  ...CONTAINER_GLOBALS,
  ...["f", "file", "p", "project-name", "project-directory", "profile", "parallel", "progress"],
  ...["env-file", "ansi"],
]);
const CONTAINER_LAUNCH_OPTIONS = new Set([...COMPOSE_OPTIONS, ...CONTAINER_OPTIONS]);
const KUBECTL_OPTIONS = new Set([
  ...["n", "namespace", "c", "container", "context", "kubeconfig", "server", "user", "cluster"],
  ...["as", "as-group", "request-timeout", "pod-running-timeout", "f", "filename", "image", "env"],
  ...["image-pull-policy", "l", "labels", "annotations", "port", "restart", "overrides", "timeout"],
]);
const REMOTE_RUNNERS = new Map([
  ["docker", CONTAINER_GLOBALS],
  ["podman", CONTAINER_GLOBALS],
  ["docker-compose", COMPOSE_OPTIONS],
  ["kubectl", KUBECTL_OPTIONS],
  ["wsl", new Set(["d", "distribution", "u", "user", "cd", "shell-type"])],
]);
const COMMAND_OPTIONS = new Set(["c", "command"]);
const SU_COMMAND_OPTIONS = new Set([...COMMAND_OPTIONS, "S", "session-command"]);
const SU_OPTIONS = new Set([
  ...SU_COMMAND_OPTIONS,
  ..."sgGw",
  ...["shell", "group", "supp-group", "whitelist-environment"],
]);
export const STANDARD_INPUTS = new Set(["-", "/dev/stdin"]);
export const WORD_WRITERS = new Set(["echo", "printf", "true", "false", ":"]);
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

const REPLACEMENT_RE = /^(?:\{\}|%+)$/u;
const COUNT_RE = /^\d+$/u;
const DIFFERENCES_RE = /^(?:permanent|\d+)$/u;
const WRAPPERS = new Map(
  Object.entries({
    sudo: {
      valued: [..."CDghpRrTtUu", "user", "group", "chdir", "host", "prompt"],
      trustAfter: afterSudo,
    },
    doas: { valued: [..."Cu"], trustAfter: () => [] },
    runuser: { valued: [...SU_OPTIONS, "u", "user"], trustAfter: () => [] },
    env: { valued: [..."Cu", "chdir", "unset"], trustAfter: afterEnv },
    exec: {
      valued: ["a"],
      trustAfter: (trusted, options) => (options.some(({ name }) => name === "c") ? [] : trusted),
    },
    nice: { valued: ["n", "adjustment"] },
    timeout: { valued: ["k", "s", "kill-after", "signal"], operands: 1 },
    stdbuf: { valued: [..."eio"] },
    xargs: {
      valued: [
        ..."adEIiLlnPRsSJ",
        ...["arg-file", "delimiter", "eof", "replace", "max-lines", "max-args", "max-procs"],
        "max-chars",
      ],
      optional: new Map([
        ["i", REPLACEMENT_RE],
        ["replace", REPLACEMENT_RE],
        ["l", COUNT_RE],
        ["max-lines", COUNT_RE],
      ]),
    },
    time: { valued: ["f", "format", "o", "output"] },
    flock: {
      valued: [...COMMAND_OPTIONS, "w", "timeout", "wait", "E", "conflict-exit-code"],
      operands: 1,
    },
    ionice: { valued: [..."cnpPu", "class", "classdata", "pid", "pgid", "uid"] },
    chroot: { valued: ["userspec", "groups"], operands: 1 },
    watch: {
      valued: ["n", "interval", "d", "differences", "g", "chgexit", "q", "equexit"],
      optional: new Map([
        ["d", DIFFERENCES_RE],
        ["differences", DIFFERENCES_RE],
        ["g", COUNT_RE],
        ["chgexit", COUNT_RE],
      ]),
    },
    command: {},
    builtin: {},
    nohup: {},
    setsid: {},
    busybox: {},
  }).map(([name, { valued = [], operands = 0, trustAfter = keepAll, optional }]) => [
    name,
    { valued: new Set(valued), operands, trustAfter, optional },
  ]),
);

function toCommandName(word) {
  const base = word.text.slice(word.text.lastIndexOf("/") + 1).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -".exe".length) : base;
}

export const NO_ENVIRONMENT = { trusted: [], exported: [] };
const toChildShell = ({ exported }) => ({ trusted: exported, exported });

const changeEnvironment = ({ trusted, exported }, change) => ({
  trusted: change(trusted),
  exported: change(exported),
});

function forgetAssigned(environment, { text }) {
  const assigned = ASSIGNMENT_RE.exec(text)?.groups.name;
  return changeEnvironment(environment, (names) => names.filter((name) => name !== assigned));
}

function collectEnvironmentOptions(options, assignments) {
  for (const { name: flag, argument } of options) {
    if (flag === "e" && argument) assignments.push(argument.replace(/^=/u, ""));
    if (flag === "env" && argument) assignments.push(argument);
  }
}

const ANALYZED_COMMANDS = new Set(["git", "gh", "pkill", "killall", "rm"]);
const REMOTE_COMMANDS = new Set([
  ...SHELLS,
  ...POWERSHELLS,
  ...EVALUATORS,
  ...SOURCES,
  ...REMOTE_RUNNERS.keys(),
  ...WRAPPERS.keys(),
  ...DOWNLOADERS,
  ...["su", "eval", "ssh", "find"],
  ...ANALYZED_COMMANDS,
]);
const unknownOption = ({ name, argument }) => argument === undefined && !REMOTE_FLAGS.has(name);
const maySplit = ({ parts }) =>
  parts.some(
    ({ isInString, name }) =>
      isInString === false || name === "@" || (name?.endsWith("[@]") && !name.startsWith("#")),
  );

function isContainerName(name, following) {
  if (!following) return false;
  const next = toCommandName(following);
  if (name === "git") return next === name || SHELLS.has(next) || POWERSHELLS.has(next);
  if (REMOTE_RUNNERS.has(name) && following.text === "exec") return false;
  return (
    (SHELLS.has(name) || POWERSHELLS.has(name) || REMOTE_RUNNERS.has(name)) &&
    REMOTE_COMMANDS.has(next)
  );
}

function leadingOptions(words, start, valued) {
  return readOptions(words, { start, valued, stopsAtOperand: true });
}

function findRemoteCommand(words, start, assignments, { valued, runsCommand }) {
  let at = start;
  while (at < words.length) {
    if (isOption(words[at])) {
      const { next, options } = leadingOptions(words, at, valued);
      collectEnvironmentOptions(options, assignments);
      at = next;
      continue;
    }
    if (runsCommand?.(words[at].text)) return at;
    const name = toCommandName(words[at]);
    if (REMOTE_COMMANDS.has(name)) {
      return !runsCommand && isContainerName(name, words[at + 1]) ? at + 1 : at;
    }
    at += 1;
  }
  return undefined;
}

function applyContainerOptions(target, { options, next, endOfOptions }) {
  for (const option of options) target.options.push(option);
  const override = options.findLast(({ name }) => name === "entrypoint");
  if (override) {
    target.entrypoint = override.argument ? override : undefined;
    target.name = target.entrypoint && toCommandName({ text: override.argument });
  }
  if (!target.entrypoint || override || endOfOptions) target.next = next;
  if (endOfOptions) return false;
  if (!target.entrypoint || override) return true;
  const parent = target.name === "pkill" && options.some(({ name }) => name === "P");
  return !parent && !options.some(unknownOption);
}

function readContainerTarget(words, start) {
  const target = { options: [], next: start, entrypoint: undefined, name: undefined };
  let at = start;
  do {
    const group = leadingOptions(words, at, CONTAINER_OPTIONS);
    if (!applyContainerOptions(target, group)) break;
    at = group.next;
    if (!target.entrypoint && group.options.some(unknownOption)) at += 1;
    while (words[at] && !isOption(words[at]) && maySplit(words[at])) {
      if (target.entrypoint) target.next = at;
      at += 1;
    }
  } while (words[at] && isOption(words[at]));
  return { ...target, imageAt: at };
}

function isWrappedCommand(words, at) {
  if (!words[at]) return false;
  if (ASSIGNMENT_RE.test(words[at].text)) return true;
  const name = toCommandName(words[at]);
  return (
    WORD_WRITERS.has(name) || (REMOTE_COMMANDS.has(name) && !isContainerName(name, words[at + 1]))
  );
}

function powerShellEntrypointAt(words, start, imageAt) {
  const findProgram = (from, pattern) =>
    words.findIndex(({ text }, at) => at >= from && pattern.test(text));
  if (imageAt > start) {
    const programAt = findProgram(imageAt, /^-c\w*(?::|$)|^[^:]+\.ps1$/iu);
    if (programAt !== -1) return programAt;
  }
  return findProgram(start, /^-[cf]\w*(?::|$)|^[^:]+\.ps1$/iu);
}

function wrapperArgumentsAt(words, { next, imageAt }, operands) {
  const start = next + 1;
  if (
    operands &&
    imageAt === start &&
    maySplit(words[next - 1]) &&
    isWrappedCommand(words, imageAt)
  ) {
    return start - operands;
  }
  return isWrappedCommand(words, imageAt + operands) ? start : imageAt + 1;
}

function commandArgumentsAt(words, target) {
  const { next, imageAt, name } = target;
  const start = next + 1;
  if (imageAt < start || !words[imageAt] || isOption(words[imageAt]) || !words[imageAt + 1]) {
    return start;
  }
  const wrapper = WRAPPERS.get(name);
  if (wrapper) return wrapperArgumentsAt(words, target, wrapper.operands);
  if (!ANALYZED_COMMANDS.has(name) && !POWERSHELLS.has(name)) return start;
  const first = words[imageAt].text;
  if (name === "git" && (first === "push" || first === "log")) return start;
  if (name === "gh" && (first === "label" || first === "issue")) return start;
  return imageAt + 1;
}

function entrypointArgumentsAt(words, target) {
  const { next, imageAt, name } = target;
  const start = next + 1;
  if (SHELLS.has(name)) {
    const { options } = readOptions(words, { start, valued: SHELL_OPTIONS });
    const flag = options.find(({ name }) => name === "c");
    return flag ? words.indexOf(flag.word, start) : start;
  }
  if (POWERSHELLS.has(name)) {
    const programAt = powerShellEntrypointAt(words, start, imageAt);
    if (programAt !== -1) return programAt;
  }
  return commandArgumentsAt(words, target);
}

function readLauncher(name, words, globalOptions) {
  const kubectl = name === "kubectl";
  const compose = !kubectl && words[globalOptions.next]?.text === "compose";
  const launcher = compose
    ? leadingOptions(words, globalOptions.next + 1, COMPOSE_OPTIONS)
    : globalOptions;
  const engine = !kubectl && !compose && name !== "docker-compose";
  let { next } = launcher;
  if (engine && words[next]?.text === "container") next += 1;
  const runsCommand = (action) =>
    action === "exec" ||
    action === "run" ||
    (kubectl && action === "debug") ||
    (engine && action === "create");
  return { name, next, options: launcher.options, kubectl, engine, runsCommand };
}

function readKubectlCommand(words, next, assignments, runsCommand) {
  let separator = next;
  while (words[separator].text !== "--") separator += 1;
  while (next < separator && !runsCommand(words[next].text)) next += 1;
  if (next === separator) return {};
  const { options } = readOptions(words.slice(next + 1, separator), { valued: KUBECTL_OPTIONS });
  collectEnvironmentOptions(options, assignments);
  return { next: separator + 1 };
}

function readRemoteTarget(words, next, assignments, { name, kubectl, engine }) {
  const action = words[next].text;
  const podmanExec = engine && name === "podman" && action === "exec";
  const valued = kubectl ? KUBECTL_OPTIONS : podmanExec ? PODMAN_EXEC_OPTIONS : CONTAINER_OPTIONS;
  const target =
    kubectl || action === "exec"
      ? leadingOptions(words, next + 1, valued)
      : readContainerTarget(words, next + 1);
  collectEnvironmentOptions(target.options, assignments);
  let unknown = target.options.some(unknownOption);
  let commandAt = target.next + 1;
  if (kubectl) {
    const command = leadingOptions(words, commandAt, valued);
    collectEnvironmentOptions(command.options, assignments);
    unknown ||= command.options.some(unknownOption);
    commandAt = command.next;
  } else if (podmanExec && target.options.some(({ name }) => name === "l" || name === "latest")) {
    commandAt = target.next;
  }
  return { target, commandAt, unknown, valued, action };
}

function readEntrypoint(words, target, commandAt, uncertain) {
  if (/\s/u.test(target.entrypoint.argument)) {
    return { next: words.length, entrypointScript: optionSource(target.entrypoint) };
  }
  const next = uncertain ? entrypointArgumentsAt(words, target) : commandAt;
  return { next, entrypoint: target.name };
}

function readRemoteCommand(words, start, { name, assignments }, lastSeparator) {
  const options = leadingOptions(words, start, REMOTE_RUNNERS.get(name));
  if (name === "wsl") return options;
  const launcher = readLauncher(name, words, options);
  const { kubectl, runsCommand } = launcher;
  let { next } = launcher;
  const maySplitThrough = (through) => words.slice(start, through + 1).some(maySplit);
  const missingAction = !runsCommand(words[next]?.text);
  if (missingAction && !launcher.options.some(unknownOption) && !maySplitThrough(next)) return {};
  if (kubectl && lastSeparator > next) {
    return readKubectlCommand(words, next, assignments, runsCommand);
  }
  if (missingAction) {
    const valued = kubectl ? KUBECTL_OPTIONS : CONTAINER_LAUNCH_OPTIONS;
    next = findRemoteCommand(words, next, assignments, { valued, runsCommand });
    if (!runsCommand(words[next]?.text)) return { next };
  }
  const { target, commandAt, unknown, valued, action } = readRemoteTarget(
    words,
    next,
    assignments,
    launcher,
  );
  const uncertain = unknown || maySplitThrough(commandAt);
  if (target.entrypoint) return readEntrypoint(words, target, commandAt, uncertain);
  const searchFrom = uncertain ? commandAt : undefined;
  return { next: kubectl && action !== "exec" ? undefined : commandAt, searchFrom, valued };
}

function collectAssignments(words, at, command, isPowerShell) {
  while (at < words.length) {
    const word = words[at];
    if (isPowerShell && word.parts[0]?.isQuoted) break;
    if (!ASSIGNMENT_RE.test(word.text)) break;
    command.assignments.push(word.text);
    command.environment = forgetAssigned(command.environment, word);
    at += 1;
  }
  return at;
}

function unwrapRemote(words, at, command, search) {
  const { assignments } = command;
  while (REMOTE_RUNNERS.has(command.name)) {
    if (command.name === "kubectl") {
      search.lastSeparator ??= words.findLastIndex(({ text }) => text === "--");
    }
    const remote = readRemoteCommand(words, at, command, search.lastSeparator);
    let { next } = remote;
    if (remote.searchFrom !== undefined && !search.exhausted) {
      const found = findRemoteCommand(words, remote.searchFrom, assignments, remote);
      search.exhausted = found === undefined;
      next = found ?? next;
    }
    if (next === undefined) break;
    command.isRemote = true;
    command.environment = NO_ENVIRONMENT;
    command.entrypointScript = remote.entrypointScript;
    command.name = remote.entrypoint ?? "";
    at = next;
  }
  return at;
}

function flockRunsScript(words, next, options) {
  return (
    options.some((option) => COMMAND_OPTIONS.has(option.name)) ||
    /^-(?:c|-command(?:=|$))/u.test(words[next + 1]?.text)
  );
}

function unwrapCommand(words, at, command, wrapper) {
  const { name } = command;
  const { options, next } = readOptions(words, { start: at, ...wrapper, stopsAtOperand: true });
  if (name === "command" && options.some(({ name }) => name === "v" || name === "V")) return at;
  if (name === "runuser" && !options.some(({ name }) => name === "u" || name === "user")) {
    command.name = "su";
    return at;
  }
  if (
    name === "watch" &&
    next === words.length - 1 &&
    !options.some(({ name }) => name === "x" || name === "exec")
  ) {
    return next;
  }
  if (name === "flock" && flockRunsScript(words, next, options)) return at;
  if (name === "xargs") command.readsArguments = true;
  command.environment = changeEnvironment(command.environment, (names) =>
    wrapper.trustAfter(names, options),
  );
  command.name = "";
  const start = next + wrapper.operands;
  if (name !== "env" || words[start]?.text !== "-") return start;
  command.environment = NO_ENVIRONMENT;
  return start + 1;
}

function unwrapLaunchers(words, command, isPowerShell) {
  const search = { exhausted: false, lastSeparator: undefined };
  let at = 0;
  while (at < words.length) {
    at = collectAssignments(words, at, command, isPowerShell);
    if (at >= words.length) break;
    command.name = toCommandName(words[at]);
    at += 1;
    if (!command.name) break;
    at = unwrapRemote(words, at, command, search);
    if (!command.name) continue;
    const wrapper = WRAPPERS.get(command.name);
    if (!wrapper) break;
    at = unwrapCommand(words, at, command, wrapper);
    if (command.name) break;
  }
  return at;
}

export function resolveCommand(original, { environment, isPowerShell }) {
  const words = isPowerShell ? skipPowerShellAssignments(original) : original;
  const command = {
    name: "",
    args: undefined,
    assignments: [],
    environment,
    isRemote: false,
    readsArguments: false,
    entrypointScript: undefined,
  };
  const at = unwrapLaunchers(words, command, isPowerShell);
  command.args = words.slice(at);
  if (!DECLARATIONS.has(command.name)) return command;
  for (const arg of command.args) {
    if (ASSIGNMENT_RE.test(arg.text)) command.assignments.push(arg.text);
  }
  return command;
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

export function afterCommand(environment, { name, args, words }) {
  if (name === "") return words.reduce(forgetAssigned, environment);
  if (DECLARATIONS.has(name)) return afterDeclaration(environment, { name, args });
  if (name !== "unset") return environment;
  return changeEnvironment(environment, (names) =>
    names.filter((known) => !args.some(({ text }) => text === known)),
  );
}

export const INPUT_USES = { data: 0, program: 1, shell: 2 };

export function readInputUse({ name, args, readsArguments }) {
  if (readsArguments) return INPUT_USES.data;
  if (EVALUATORS.has(name)) return INPUT_USES.program;
  if (POWERSHELLS.has(name)) {
    return powerShellProgram(name, args).readsInput ? INPUT_USES.program : INPUT_USES.data;
  }
  if (SOURCES.has(name)) {
    return args[0]?.text === "/dev/stdin" ? INPUT_USES.shell : INPUT_USES.data;
  }
  if (name === "ssh") {
    return findRemoteWords(args).length === 0 ? INPUT_USES.shell : INPUT_USES.data;
  }
  return interpreterInput(name, args);
}

function interpreterInput(name, args) {
  if (SHELLS.has(name)) {
    const isRun = runsInput(args, { valued: SHELL_OPTIONS, programs: new Set("c"), always: "s" });
    return isRun ? INPUT_USES.shell : INPUT_USES.data;
  }
  const interpreter = INTERPRETERS.find((candidate) => candidate.name.test(name));
  return interpreter && runsInput(args, interpreter) ? INPUT_USES.program : INPUT_USES.data;
}

function runsInput(args, { valued, programs, always }) {
  const { options, next } = leadingOptions(args, 0, valued);
  if (options.some((option) => programs.has(option.name))) return false;
  if (options.some((option) => option.name === always)) return true;
  return args[next] === undefined || STANDARD_INPUTS.has(args[next].text);
}

function findRemoteWords(args) {
  const { next } = leadingOptions(args, 0, SSH_OPTIONS);
  return args.slice(next + 1);
}

function powerShellSource(name, args) {
  const { start, offset, end } = powerShellProgram(name, args);
  if (start === undefined || start >= args.length) return;
  const source = joinWords(args.slice(start, end));
  return offset ? sliceSource(source, offset, source.text.length) : source;
}

function readProgramSource({ name, args }) {
  if (args.length === 0) return;
  if (name === "eval" || name === "watch") return joinWords(args);
  if (EVALUATORS.has(name) || POWERSHELLS.has(name)) return powerShellSource(name, args);
  if (name !== "trap" && !SHELLS.has(name)) return;
  const valued = name === "trap" ? undefined : SHELL_OPTIONS;
  const { options, next } = leadingOptions(args, 0, valued);
  const isProgram = name === "trap" || options.some((option) => option.name === "c");
  if (isProgram && args[next]) return joinWords([args[next]]);
}

function readCommandOption(command) {
  const su = command.name === "su";
  const valued = su ? SU_OPTIONS : WRAPPERS.get("flock").valued;
  const programs = su ? SU_COMMAND_OPTIONS : COMMAND_OPTIONS;
  const { options } = readOptions(command.args, { valued });
  const program = options.find(({ name }) => programs.has(name));
  if (!program?.argument) return [];
  const environment = su ? NO_ENVIRONMENT : toChildShell(command.environment);
  return [{ source: optionSource(program), environment, isPowerShell: false }];
}

export function readScriptArguments(command, { isPowerShell }) {
  if (command.entrypointScript) {
    return [{ source: command.entrypointScript, environment: NO_ENVIRONMENT, isPowerShell: false }];
  }
  if (command.name === "su" || command.name === "flock") return readCommandOption(command);
  if (command.name === "ssh") {
    const remoteWords = findRemoteWords(command.args);
    return remoteWords.length === 0
      ? []
      : [{ source: joinWords(remoteWords), environment: NO_ENVIRONMENT, isPowerShell: false }];
  }
  const source = readProgramSource(command);
  if (!source) return [];
  const { name, environment } = command;
  const isChild = SHELLS.has(name) || name === "watch" || POWERSHELLS.has(name);
  return [
    {
      source,
      environment: isChild ? toChildShell(environment) : environment,
      isPowerShell: POWERSHELLS.has(name) || EVALUATORS.has(name) || (isPowerShell && !isChild),
    },
  ];
}
