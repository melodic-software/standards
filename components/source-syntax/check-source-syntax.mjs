import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const USAGE =
  "Usage: node check-source-syntax.mjs <git pathspec>...\nReads every tracked file that a pathspec matches with the parser of its language.";
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
  });
  if (result.error) {
    throw new Error(`${command} did not run: ${result.error.message}`);
  }
  return result;
}

function parseWith(command, ...args) {
  return (file) => {
    const { status, stderr } = run(command, [...args, file]);
    return status === 0 ? null : stderr.trim() || `${command} ended with status ${status}`;
  };
}

function parseJson(file) {
  try {
    JSON.parse(readFileSync(file, "utf8"));
    return null;
  } catch (error) {
    return error.message;
  }
}

const bash = parseWith("bash", "-n");
const node = parseWith(process.execPath, "--check");
const PARSERS = {
  ".bash": bash,
  ".cjs": node,
  ".js": node,
  ".json": parseJson,
  ".mjs": node,
  ".sh": bash,
};

function trackedFiles(pathspec) {
  const { status, stderr, stdout } = run("git", ["ls-files", "-z", "--", pathspec]);
  if (status !== 0) {
    throw new Error(`git could not list ${pathspec}: ${stderr.trim()}`);
  }
  return stdout.split("\0").filter(Boolean);
}

function problemOf(file) {
  const parse = PARSERS[path.extname(file)];
  return parse
    ? parse(`./${file}`)
    : `no parser for this kind of file; known are ${Object.keys(PARSERS).join(", ")}`;
}

function main(pathspecs) {
  if (pathspecs.length === 0) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const files = new Set();
  const problems = [];
  for (const pathspec of pathspecs) {
    // Why: a file deleted in the working tree is still tracked until the deletion is staged.
    const matches = trackedFiles(pathspec).filter((file) => existsSync(file));
    if (matches.length === 0) {
      problems.push(
        `${pathspec}: no tracked file in the working tree matches, so nothing was checked`,
      );
    }
    for (const file of matches) files.add(file);
  }
  for (const file of files) {
    const problem = problemOf(file);
    if (problem) problems.push(`${file}: ${problem}`);
  }
  for (const problem of problems) process.stderr.write(`source-syntax: ${problem}\n`);
  process.stdout.write(
    `source-syntax: ${files.size} file(s) checked, ${problems.length} problem(s).\n`,
  );
  return problems.length === 0 ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
