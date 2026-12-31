import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Why: it runs the tests of a checked-out ci-workflows, and that repository judges their skips.
const TESTS_OF_ANOTHER_REPOSITORY = ".github/capabilities/ci-tools/check-caller-tests.ts";
const SHELL_TESTS = ["*.test.sh"];
const COMMANDS = [
  "package.json",
  "**/package.json",
  ".github/**",
  "harness/**",
  "scripts/**",
  ":(exclude,glob)**/*.test.*",
  `:(exclude)${TESTS_OF_ANOTHER_REPOSITORY}`,
];
const TOOL_GUARD_RE = /^( *)if (?!!)[^\n]*\bcommand -v\b[^\n]*\bthen\n(?=([\s\S]*?)^\1fi$)/gmu;

function findAll(pattern) {
  return (text) => [...text.matchAll(pattern)];
}

function findGuardsWithoutElse(text) {
  return findAll(TOOL_GUARD_RE)(text).filter(
    ([, indent, body]) => !new RegExp(`^${indent}(?:else|elif)\\b`, "mu").test(body),
  );
}

const RULES = [
  {
    rule: "node-test-without-config",
    files: [COMMANDS, SHELL_TESTS],
    find: findAll(
      /(?<![\w-])-{2}test(?![\w-])(?!["',\s]+--config-file=harness\/node-test\.config\.json\b)|\bnode (?!--)[^\n|&;]*\.test\.[cm]?[jt]s\b/gu,
    ),
    fix: "start the tests with node --test --config-file=harness/node-test.config.json.",
  },
  {
    rule: "python-test-without-runner",
    files: [COMMANDS, SHELL_TESTS],
    find: findAll(
      /(?<![\w-])-m["',\s]+(?:unittest|pytest)\b|\bpython3?\b(?![^\n]*\brun-unittest\.py)[^\n]*\btest_\w+\.py\b/gu,
    ),
    fix: "start the tests with python3 harness/run-unittest.py.",
  },
  {
    rule: "silent-tool-guard",
    files: [SHELL_TESTS],
    find: findGuardsWithoutElse,
    fix: "add an else branch that calls skip_case with the reason.",
  },
];

function listFiles(root, patterns) {
  const args = ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--"];
  return execFileSync("git", [...args, ...patterns], { encoding: "utf8" })
    .split("\0")
    .filter((name) => name && existsSync(path.join(root, name)));
}

async function applyRule(root, { rule, files, find, fix }) {
  const message = `a test that a missing tool leaves out would pass in CI. Fix: ${fix}`;
  const names = files.flatMap((patterns) => listFiles(root, patterns));
  const groups = await Promise.all(
    names.map(async (name) => {
      const text = await readFile(path.join(root, name), "utf8");
      return find(text).map(({ index }) => {
        const line = text.slice(0, index).split("\n").length;
        return { rule, file: `${name}:${line}`, message };
      });
    }),
  );
  return groups.flat();
}

export async function checkSkippedTestsFailInCi(root) {
  const groups = await Promise.all(RULES.map((rule) => applyRule(root, rule)));
  return groups.flat();
}
