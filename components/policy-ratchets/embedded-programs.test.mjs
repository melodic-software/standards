import assert from "node:assert/strict";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { commitFiles, usePullRequest } from "./test-repository.mjs";

const RULE = "max-embedded-program-lines";
const linesOf = (count, prefix = "total") =>
  Array.from({ length: count }, (_, index) => `${prefix}[${String(index)}] = ${String(index)}`);
const awk = (lines) => `awk '\n${lines.join("\n")}\n' "$1"\n`;
const heredoc = (command, lines) => `${command} <<'EOF'\n${lines.join("\n")}\nEOF\n`;
const python = (lines) => heredoc("python3 -", lines);
const entries = (files) => Object.entries(files).map(([path, content]) => ({ path, content }));

function evaluate(base, head, options = {}) {
  const files = entries(head);
  const baseFiles = entries(base);
  return evaluatePolicyRatchets({ files, baseFiles, changes: { files, baseFiles }, ...options });
}

function blocked(base, head, options) {
  return evaluate(base, head, options)
    .blockingFindings.filter(({ rule }) => rule === RULE)
    .map(({ file, line }) => `${file}:${String(line)}`);
}

const PROGRAM = linesOf(30);
for (const [name, script, line] of [
  ["awk", awk(PROGRAM), 1],
  ["gawk with options", `gawk -F '\\t' -v name="$1" -- ${awk(PROGRAM).slice(4)}`, 1],
  ["awk text from standard input", heredoc("awk -f - report.txt", PROGRAM), 2],
  ["jq after --arg", `jq -r --arg name "$1" '${PROGRAM.join("\n")}' report.json\n`, 1],
  ["jq from a process substitution", `jq -f <(cat <<'EOF'\n${PROGRAM.join("\n")}\nEOF\n) a\n`, 2],
  ["a Python heredoc", python(PROGRAM), 2],
  ["python -c", `python3 -Ic "\n${PROGRAM.join("\n")}\n"\n`, 1],
  [
    "a heredoc on another descriptor",
    heredoc("python3 /dev/fd/3 3", PROGRAM).replace("3 <", "3<"),
    2,
  ],
  ["a piped heredoc", heredoc("cat", PROGRAM).replace("EOF'", "EOF' | python3 -"), 2],
  ["a printed program", `printf '%s\n' '${PROGRAM.join("\n")}' |\n  node -\n`, 2],
  ["a here-string", `node <<<'${PROGRAM.join("\n")}'\n`, 1],
  ["node --eval=", `node --eval='${PROGRAM.join("\n")}'\n`, 1],
  ["perl -ne", `perl -lne '${PROGRAM.join("\n")}' report.txt\n`, 1],
  ["PowerShell", `pwsh.exe -NoProfile -Command '${PROGRAM.join("\n")}'\n`, 1],
  ["PowerShell from standard input", heredoc("pwsh -NoProfile -Command -", PROGRAM), 2],
  ["an interpreter in a variable", heredoc(`"\${PYTHON_BIN:-python3}" -`, PROGRAM), 2],
  ["an interpreter behind a wrapper", heredoc("env -i timeout 5 /usr/bin/python3 -", PROGRAM), 2],
  ["an interpreter in an array", `command=(\n  awk\n  '${PROGRAM.join("\n")}'\n)\n`, 3],
  ["a program in a variable", `text='${PROGRAM.join("\n")}'\nawk "$text" report.txt\n`, 1],
  [
    "a program that read stores",
    `${heredoc("IFS= read -r -d '' REPORT_AWK", PROGRAM)}awk "$REPORT_AWK" report.txt\n`,
    2,
  ],
  [
    "a program inside a substitution in a case branch",
    `case "$1" in\nlist) total=$(\n${awk(PROGRAM)}) ;;\nesac\n`,
    3,
  ],
]) {
  test(`a new program over the cap blocks at its own line: ${name}`, () => {
    assert.deepEqual(blocked({}, { "a.sh": script }), [`a.sh:${String(line)}`]);
  });
}

const DATA = PROGRAM.join("\n");
for (const [name, script] of [
  ["a program at the cap", `${awk([...linesOf(25), "", "  "])}`],
  ["a heredoc that is only written to a file", heredoc("cat >report.py", PROGRAM)],
  ["a heredoc that a script file reads", heredoc("python3 report.py", PROGRAM)],
  ["a heredoc that a module reads", heredoc("python3 -m json.tool", PROGRAM)],
  ["a heredoc that a short program reads", heredoc("jq -r .name", PROGRAM)],
  ["text that is piped to a short program", `printf '%s' '${DATA}' | python3 -c 'print(1)'\n`],
  ["text that grep searches for the name of a tool", heredoc("grep -c node", PROGRAM)],
  ["a value of --arg", `jq -n --arg text '${DATA}' '$text'\n`],
  ["an argument after the program", `awk 'NR == 1' '${DATA}'\n`],
  ["a string of another command", `git commit -m 'awk\n${DATA}'\n`],
  ["a program in a comment", `# awk '\n#${PROGRAM.join("\n#")}\n`],
  ["a program in a heredoc that is data", heredoc("cat >b.sh", [awk(PROGRAM)])],
]) {
  test(`says nothing about ${name}`, () => {
    assert.deepEqual(blocked({}, { "a.test.sh": script }), []);
  });
}

test("quotes, arithmetic and parameter operations before a program do not hide it", () => {
  const before = String.raw`size=$((1 << 4)); (( size << 2 ))
name="\${1//\'/}" other="\${2:-'}'}" word=\${3#"(" } last="\`echo \"a\"\`"
for ((i = 0; i < 3; i++)); do echo "a # b" $'it\'s' \${#name}; done # it's
if [[ "$1" =~ ^(a|b)$ ]]; then echo "$(case "$1" in a) echo ")" ;; esac)"; fi
case x in (x) echo 1 ;; *) echo \' ;; esac
`.replaceAll(/\\(?=[$`])/gu, "");
  assert.deepEqual(blocked({}, { "a.sh": `${before}${python(PROGRAM)}` }), ["a.sh:7"]);
});

test("a run of unclosed parentheses is read in linear time", () => {
  assert.deepEqual(blocked({}, { "a.sh": `${"$((".repeat(200)}\n${python(PROGRAM)}` }), ["a.sh:3"]);
});

test("test files, files with a shell shebang and Windows line ends are read; other files are not", () => {
  const script = python(PROGRAM);
  const head = {
    "a.test.sh": script,
    "b.sh": script.replaceAll("\n", "\r\n"),
    "bin/report": `#!/usr/bin/env bash\n${script}`,
    "notes.md": script,
  };
  assert.deepEqual(blocked({}, head), ["a.test.sh:2", "b.sh:2", "bin/report:3"]);
});

test("an old program stays silent, and blocks again when it grows", () => {
  const old = { "a.sh": awk(linesOf(720)) };
  assert.deepEqual(blocked(old, { "a.sh": `echo start\n${old["a.sh"]}` }), []);
  assert.deepEqual(blocked(old, { "a.sh": awk(linesOf(700)) }), []);
  assert.deepEqual(blocked(old, { "a.sh": awk(linesOf(721)) }), ["a.sh:1"]);
  assert.deepEqual(blocked({ "a.sh": awk(linesOf(25)) }, { "a.sh": awk(linesOf(26)) }), ["a.sh:1"]);
});

test("a program that only moves is old, and a second copy of it is new", () => {
  const program = linesOf(40);
  const base = { "a.sh": awk(program), "b.sh": "echo b\n" };
  assert.deepEqual(blocked(base, { "a.sh": "echo a\n", "b.sh": awk(program) }), []);
  assert.deepEqual(blocked(base, { "a.sh": awk(program), "b.sh": awk(program) }), ["b.sh:1"]);
});

test("a rewrite in the same file is old while it does not grow", () => {
  const base = { "a.sh": awk(linesOf(40)) };
  assert.deepEqual(blocked(base, { "a.sh": awk(linesOf(40, "sum")) }), []);
  assert.deepEqual(blocked(base, { "a.sh": awk(linesOf(41, "sum")) }), ["a.sh:1"]);
  assert.deepEqual(blocked(base, { "a.sh": python(linesOf(30)) }), ["a.sh:2"]);
  assert.deepEqual(blocked(base, { "a.sh": "", "b.sh": awk(linesOf(40, "sum")) }), ["b.sh:1"]);
});

test("an old program that shrinks does not pay for a new one, and a small new one does not take its place", () => {
  const program = linesOf(40);
  const base = { "a.sh": awk(program) };
  const shrunk = awk(program.slice(0, 20));
  assert.deepEqual(blocked(base, { "a.sh": shrunk + awk(linesOf(30, "sum")) }), ["a.sh:23"]);
  const edited = awk([...program.slice(1), "changed = 1"]);
  assert.deepEqual(blocked(base, { "a.sh": awk([program[5]]) + edited }), []);
});

test("splitting a script passes, and blocks when a program also grows", (t) => {
  const report = linesOf(40, "report");
  const summary = linesOf(30, "summary");
  const rootDir = usePullRequest(t, {
    base: { "a.sh": awk(report) + python(summary) },
    head: { "a.sh": awk(report), "b.sh": python(summary) },
  });
  const check = () => {
    const { blockingFindings } = runPolicyRatchets({ rootDir, baseRef: "main" });
    return blockingFindings.map(({ rule, file, line }) => [rule, file, line]);
  };
  assert.deepEqual(check(), []);
  commitFiles(rootDir, { "b.sh": python([...summary, "extra = 1"]) });
  assert.deepEqual(check(), [[RULE, "b.sh", 2]]);
});

test("the message names the sizes and a fix that clears the finding", () => {
  const [created] = evaluate({}, { "a.sh": awk(PROGRAM) }).blockingFindings;
  assert.match(
    created.message,
    /^this shell script embeds a new awk program of 30 .*\(max 25\)\. /u,
  );
  assert.match(created.message, /\. Fix: \S.*\(awk -f <name>\.awk\).*\. Not a fix: \S.*\.$/u);
  const base = { "a.sh": awk(linesOf(28)) };
  const [grown] = evaluate(base, { "a.sh": awk(PROGRAM) }).blockingFindings;
  assert.match(grown.message, /^the embedded awk program grew from 28 to 30 .*\(max 25\)\. Fix: /u);
  const fixed = { "a.sh": `awk -f "\${0%/*}/a.awk" "$1"\n`, "a.awk": DATA };
  assert.deepEqual(blocked({}, fixed), []);
});

test("the cap is a setting, and a run without a base reports nothing", () => {
  const head = { "a.sh": awk(linesOf(20)) };
  assert.deepEqual(blocked({}, head, { ratchets: { maxEmbeddedProgramLines: 19 } }), ["a.sh:1"]);
  assert.deepEqual(blocked({}, head, { ratchets: { maxEmbeddedProgramLines: 20 } }), []);
  const { blockingFindings } = evaluatePolicyRatchets({ files: entries({ "a.sh": awk(PROGRAM) }) });
  assert.deepEqual(blockingFindings, []);
});
