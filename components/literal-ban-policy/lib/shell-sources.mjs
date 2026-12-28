import { isWorkflowFile, isWorkflowOrAction } from "./repository-paths.mjs";
import { SourceText } from "./source-text.mjs";
import { readYaml } from "./yaml-reader.mjs";

const SHELL_FILE_RE = /(?:^|\/)[^./]+$|\.(?:bash|dash|zsh|ksh|sh)$/iu;
const POWERSHELL_FILE_RE = /\.ps[md]?1$/iu;
const FOREIGN_SHEBANG_RE = /^#!(?!.*\b(?:bash|dash|zsh|ksh|sh)\b)/u;
const POWERSHELL_RE = /\b(?:pwsh|powershell)\b/iu;
const FOREIGN_SHELL_RE = /^(?:python|node|perl|ruby)/u;
const WINDOWS_RUNNER_RE = /^windows\b/iu;

const childOf = (node, key) => (node instanceof Map ? node.get(key) : undefined);
const itemsOf = (node) => (Array.isArray(node) ? node : []);
const textOf = (node) => (node instanceof SourceText ? node.text : undefined);

function oncePerNode(read) {
  const results = new WeakMap();
  return (node) => {
    if (!(node instanceof Object)) return undefined;
    if (!results.has(node)) results.set(node, read(node));
    return results.get(node);
  };
}

const readShellKind = oncePerNode((node) => {
  const shell = textOf(node);
  if (shell === undefined) return undefined;
  if (FOREIGN_SHELL_RE.test(shell)) return "foreign";
  return POWERSHELL_RE.test(shell) ? "powershell" : "posix";
});

const readDefaultShellKind = (node) =>
  readShellKind(childOf(childOf(childOf(node, "defaults"), "run"), "shell"));

const areWindowsLabels = oncePerNode((labels) =>
  (Array.isArray(labels) ? labels : [labels]).some((label) =>
    WINDOWS_RUNNER_RE.test(textOf(label) ?? ""),
  ),
);

function readRunnerShellKind(job) {
  const runsOn = childOf(job, "runs-on");
  return areWindowsLabels(childOf(runsOn, "labels") ?? runsOn) ? "powershell" : "posix";
}

function readStepLists(root, rel) {
  const workflow = isWorkflowFile(rel);
  const section = childOf(root, workflow ? "jobs" : "runs");
  if (section === undefined) {
    const steps = childOf(root, "steps") ?? [root];
    return [{ steps, defaultKind: readDefaultShellKind(root) ?? readRunnerShellKind(root) }];
  }
  if (!workflow) return [{ steps: childOf(section, "steps"), defaultKind: "posix" }];
  if (!(section instanceof Map)) return [];
  const workflowKind = readDefaultShellKind(root);
  return [...section.values()].map((job) => ({
    steps: childOf(job, "steps"),
    defaultKind: readDefaultShellKind(job) ?? workflowKind ?? readRunnerShellKind(job),
  }));
}

function readRunScripts(root, rel) {
  if (root instanceof SourceText)
    return [{ source: root, isRunnerStep: true, isPowerShell: false }];
  const seen = { posix: new Set(), powershell: new Set(), foreign: new Set() };
  const isNew = (node, kind) => !seen[kind].has(node) && seen[kind].add(node);
  const scripts = [];
  for (const { steps, defaultKind } of readStepLists(root, rel)) {
    if (!isNew(steps, defaultKind)) continue;
    for (const step of itemsOf(steps)) {
      const source = childOf(step, "run");
      const kind = readShellKind(childOf(step, "shell")) ?? defaultKind;
      if (kind === "foreign" || !(source instanceof SourceText) || !isNew(source, kind)) continue;
      scripts.push({ source, isRunnerStep: true, isPowerShell: kind === "powershell" });
    }
  }
  return scripts;
}

export function readShellScripts(text, rel) {
  if (isWorkflowOrAction(rel)) return readRunScripts(readYaml(text), rel);
  const source = SourceText.fromLines(text.replaceAll("\r\n", "\n"));
  const isPowerShell = POWERSHELL_FILE_RE.test(rel);
  const [firstLine] = source.text.split("\n", 1);
  const isShell = SHELL_FILE_RE.test(rel) && !FOREIGN_SHEBANG_RE.test(firstLine);
  if (!isPowerShell && !isShell) return [];
  return [{ source, isRunnerStep: false, isPowerShell }];
}
