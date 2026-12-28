import { adrFileMatcher, adrNumber } from "./parse-adr.mjs";

const COMMIT_MARKER = "commit";
const HISTORY_ARGS = [
  "-c",
  "core.quotepath=off",
  "log",
  "--first-parent",
  "-m",
  "--reverse",
  "--find-renames",
  "--name-status",
  `--format=tformat:${COMMIT_MARKER}`,
  "--",
];
const LINE_BREAK_RE = /\r?\n/u;

function commitAdditions(active, additions) {
  for (const number of additions) {
    active.set(number, (active.get(number) ?? 0) + 1);
  }
  additions.length = 0;
}

function parseHistoryTransition(line, numberOf) {
  const [status, file, destination] = line.split("\t");
  const isRename = status.startsWith("R");
  const before = status === "D" || isRename ? numberOf(file) : undefined;
  const after = status === "A" ? numberOf(file) : numberOf(destination);
  return { before, after };
}

function applyTransition(active, retired, additions, { before, after }) {
  if (before === after) return;
  if (before) {
    const remaining = (active.get(before) ?? 1) - 1;
    active.set(before, remaining);
    if (remaining === 0) retired.add(before);
  }
  if (after) additions.push(after);
}

function retiredAdrNumbers(log, config) {
  const matches = adrFileMatcher(config);
  const numberOf = (file) => (file && matches(file) ? adrNumber(file) : undefined);
  const retired = new Set();
  const active = new Map();
  const additions = [];
  for (const line of log.split(LINE_BREAK_RE)) {
    if (line === COMMIT_MARKER) {
      commitAdditions(active, additions);
      continue;
    }
    applyTransition(active, retired, additions, parseHistoryTransition(line, numberOf));
  }
  return retired;
}

export function readHistory({ config, hasGit, git }) {
  const skip = (reason) => ({
    retiredNumbers: new Set(),
    notes: [`Skipped retired ADR numbers because ${reason}.`],
  });
  if (!config.forbidReusedRetiredNumbers) return { retiredNumbers: new Set(), notes: [] };
  if (!hasGit) return skip("the repository has no .git metadata");
  if (git(["rev-parse", "--is-shallow-repository"]).trim() === "true") {
    return skip("the checkout is shallow");
  }
  try {
    git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  } catch (error) {
    if (error.status === 1) return skip("the repository has no commits");
    throw error;
  }
  const log = git([...HISTORY_ARGS, config.adrDirectory]);
  return { retiredNumbers: retiredAdrNumbers(log, config), notes: [] };
}
