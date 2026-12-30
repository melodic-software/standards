import assert from "node:assert/strict";
import test from "node:test";

import { runPolicyRatchets } from "./check-policy-ratchets.mjs";
import { readPrograms } from "./lib/embedded-program-reader.mjs";
import { evaluatePolicyRatchets } from "./lib/evaluator.mjs";
import { parseShellCommands } from "./lib/shell-commands.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";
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
const DATA = PROGRAM.join("\n");
const HALVES = [linesOf(18, "first"), linesOf(18, "second")].map((lines) => lines.join("\n"));
const [LONG, REST] = [linesOf(20, "long"), linesOf(10, "rest")].map((lines) => lines.join("\n"));
const oneOf = (name, first, second) =>
  `if a; then ${name}='${first}'; else ${name}='${second}'; fi\n`;
const cased = (lines) => ["case x in", "x) y=1 ;;", "esac", awk(lines)].join("\n");
for (const [name, script, line] of [
  ["awk", awk(PROGRAM), 1],
  ["gawk with options", `gawk -F '\\t' -v name="$1" -- ${awk(PROGRAM).slice(4)}`, 1],
  ["awk text from standard input", heredoc("awk -f - report.txt", PROGRAM), 2],
  ["jq after --arg", `jq -r --arg name "$1" '${DATA}' report.json\n`, 1],
  ["jq from a process substitution", `jq -f <(cat <<'EOF'\n${DATA}\nEOF\n) a\n`, 2],
  ["a Python heredoc", python(PROGRAM), 2],
  ["python -c", `python3 -Ic "\n${DATA}\n"\n`, 1],
  [
    "a heredoc on another descriptor",
    heredoc("python3 /dev/fd/3 3", PROGRAM).replace("3 <", "3<"),
    2,
  ],
  ["a piped heredoc", heredoc("cat", PROGRAM).replace("EOF'", "EOF' | python3 -"), 2],
  ["a printed program", `printf '%s\n' '${DATA}' |\n  node -\n`, 2],
  ["a here-string", `node <<<'${DATA}'\n`, 1],
  ["node --eval=", `node --eval='${DATA}'\n`, 1],
  ["perl -ne", `perl -lne '${DATA}' report.txt\n`, 1],
  ["PowerShell", `pwsh.exe -NoProfile -Command '${DATA}'\n`, 1],
  ["PowerShell from standard input", heredoc("pwsh -NoProfile -Command -", PROGRAM), 2],
  ["an interpreter in a variable", heredoc(`"\${PYTHON_BIN:-python3}" -`, PROGRAM), 2],
  ["an interpreter behind a wrapper", heredoc("env -i timeout 5 /usr/bin/python3 -", PROGRAM), 2],
  ["an interpreter in an array", `command=(\n  awk\n  '${DATA}'\n)\n`, 3],
  ["a program in a variable", `text='${DATA}'\nawk "$text" report.txt\n`, 1],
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
  ["gawk with long options", `gawk --assign a=1 --field-separator , ${awk(PROGRAM).slice(4)}`, 1],
  ["gawk with an included library", `gawk --include inplace ${awk(PROGRAM).slice(4)}`, 1],
  ["node with a separate input type", heredoc("node --input-type module -", PROGRAM), 2],
  ["a process substitution on standard input", `python3 - < <(${heredoc("cat", PROGRAM)})\n`, 2],
  ["a heredoc with tabs before its end", `python3 - <<-EOF\n${DATA}\n\tEOF\necho "$1"\n`, 2],
  ["a program inside backticks", `total=\`${awk(PROGRAM)}\`\n`, 1],
  ["a program after a case in a substitution", `total="$(${cased(PROGRAM)})"\n`, 4],
  ["an interpreter behind a function", `with_timeout 5 python3 -c '${DATA}'\n`, 1],
  ["an interpreter variable behind a wrapper", `env -i "$NODE_BIN" -e '${DATA}'\n`, 1],
  ["two variables", `a='${HALVES[0]}'\nb='${HALVES[1]}'\nawk "$a$b" "$1"\n`, 1],
  ["a variable that grows", `p='${HALVES[0]}'\np+='${HALVES[1]}'\nawk "$p" "$1"\n`, 1],
  ["a variable that repeats itself", `p='${HALVES[0]}'\np="$p"'${HALVES[1]}'\nawk "$p"\n`, 19],
  ["repeated -e options", `gawk -e '${HALVES[0]}' -e '${HALVES[1]}' "$1"\n`, 1],
  ["several printed parts", `printf '%s\\n' '${HALVES[0]}' '${HALVES[1]}' | python3 -\n`, 1],
  ["several PowerShell arguments", `pwsh -Command '${HALVES[0]}' '${HALVES[1]}'\n`, 1],
  [
    "variables in a heredoc",
    `a='${HALVES[0]}'\nb='${HALVES[1]}'\npython3 - <<EOF\n$a\n$b\nEOF\n`,
    1,
  ],
  ["an argument array", `args=(-F: '${DATA}')\nawk "\${args[@]}" "$1"\n`, 1],
  [
    "an argument array that grows",
    `args=()\nargs+=(--arg a b '${DATA}')\njq "\${args[@]+"\${args[@]}"}" "$1"\n`,
    2,
  ],
  ["the first of two values", `if a; then p='${DATA}'; else p=1; fi\nawk "$p" "$1"\n`, 1],
  [
    "the first of two argument arrays",
    `if a; then args=('${DATA}'); else args=(1); fi\nawk "\${args[@]}"\n`,
    1,
  ],
  ["the first of two values beside other text", `${oneOf("p", LONG, 1)}awk "$p"'${REST}'\n`, 1],
  ["the last of two values beside other text", `${oneOf("p", 1, LONG)}awk "$p"'${REST}'\n`, 1],
  [
    "a value that takes one of two values",
    `${oneOf("a", LONG, 1)}p="$a"'${REST}'\nawk "$p" "$1"\n`,
    1,
  ],
  [
    "the longest values of two variables",
    `${oneOf("a", HALVES[0], 1)}${oneOf("b", HALVES[1], 1)}awk "$a$b" "$1"\n`,
    1,
  ],
  ["a value that grows after a branch", `${oneOf("p", LONG, 1)}p+='${REST}'\nawk "$p" "$1"\n`, 1],
  [
    "a value from a case branch",
    `case "$1" in\na) p='${LONG}' ;;\n*) p=1 ;;\nesac\nawk "$p"'${REST}'\n`,
    2,
  ],
  [
    "a value that one command may replace",
    `p='${LONG}'\n[[ "$1" ]] && p=1\nawk "$p"'${REST}'\n`,
    1,
  ],
  [
    "a value that a group of commands may replace",
    `p='${LONG}'\n[[ "$1" ]] || { echo a; p=1; }\nawk "$p"'${REST}'\n`,
    1,
  ],
  [
    "a value that another case branch replaces",
    `p='${LONG}'\ncase "$1" in\na) p=1 ;;\n*) awk "$p"'${REST}' ;;\nesac\n`,
    1,
  ],
  [
    "a value that the other branch replaces",
    `p='${LONG}'\nif a; then p=1; else awk "$p"'${REST}'; fi\n`,
    1,
  ],
  ["a value that a subshell replaces", `p='${LONG}'\n(p=1)\nawk "$p"'${REST}'\n`, 1],
  [
    "a variable that both branches extend",
    `if a; then p="$p ${DATA}"; else p="$p x"; fi\nawk "$p"\n`,
    1,
  ],
  [
    "a value for the next round of a loop",
    `p=1\nwhile a; do\nawk "$p"'${REST}'\np='${LONG}'\ndone\n`,
    13,
  ],
  ["a global value that a function declares", `a() { declare -g p='${DATA}'; }\nawk "$p"\n`, 1],
  ["a declared value that a function reads", `declare p='${DATA}'\na() { awk "$p"; }\n`, 1],
  ["a sourced interpreter array", `PY=()\nfind_python\n"\${PY[@]}" -c '${DATA}'\n`, 3],
  ["printf -v", `printf -v P '%s' '${DATA}'\nawk "$P" "$1"\n`, 1],
  ["mapfile", `${heredoc("mapfile -t P", PROGRAM)}awk "\${P[*]}" "$1"\n`, 2],
]) {
  test(`a new program over the cap blocks at its own line: ${name}`, () => {
    assert.deepEqual(blocked({}, { "a.sh": script }), [`a.sh:${String(line)}`]);
  });
}

for (const [name, script] of [
  ["a program at the cap", awk([...linesOf(25), "", "  "])],
  [
    "a program at the cap whose heredoc end has a tab",
    `python3 - <<-EOF\n${linesOf(25).join("\n")}\n\tEOF\necho done\n`,
  ],
  ["a heredoc that is only written to a file", heredoc("cat >report.py", PROGRAM)],
  ["a heredoc that a script file reads", heredoc("python3 report.py", PROGRAM)],
  ["a heredoc that a module reads", heredoc("python3 -m json.tool", PROGRAM)],
  ["a heredoc that a short program reads", heredoc("jq -r .name", PROGRAM)],
  ["text that is piped to a short program", `printf '%s' '${DATA}' | python3 -c 'print(1)'\n`],
  ["text that grep searches for the name of a tool", heredoc("grep -c node", PROGRAM)],
  ["a value of --arg", `jq -n --arg text '${DATA}' '$text'\n`],
  ["an argument after the program", `awk 'NR == 1' '${DATA}'\n`],
  ["a string of another command", `git commit -m 'awk\n${DATA}'\n`],
  ["data for a variable that names no interpreter", heredoc('"$HOOK_PY"', PROGRAM)],
  ["data for a script with an interpreter in its name", heredoc('bash "$NODE_HOOK"', PROGRAM)],
  ["data for a remote host", heredoc('ssh "$NODE"', PROGRAM)],
  ["a value beside the name of a tool", `assert_eq awk '${DATA}'\n`],
  ["a value after an option that names a tool", `gh issue create --label jq --body '${DATA}'\n`],
  [
    "a local variable of another function",
    `a() { local d='{ print }'; awk "$d"; }\nb() {\n  local d='${DATA}'\n  post "$d"\n}\n`,
  ],
  [
    "a local variable of another function beside a global one",
    `d='{ print }'\na() { awk "$d"; }\nb() {\n  local d='${DATA}'\n  post "$d"\n}\n`,
  ],
  [
    "a variable that another function declares before it is set",
    `d='{ print }'\na() { awk "$d"; }\nb() {\n  local c d\n  d='${DATA}'\n  post "$d"\n}\n`,
  ],
  [
    "a global variable that a local one hides",
    `d='${DATA}'\npost "$d"\na() { local d='{ print }'; awk "$d"; }\n`,
  ],
  ["two short values of one variable", `${oneOf("p", LONG, REST)}awk "$p" "$1"\n`],
  ["a value that is replaced", `p='${LONG}'\nawk "$p"\np=1\nawk "$p"'${REST}'\n`],
  [
    "a value that a function replaces",
    `function a {\n  p='${LONG}'\n  awk "$p"\n  p=1\n  awk "$p"'${REST}'\n}\n`,
  ],
  [
    "a value that each round of a loop replaces",
    `while a; do\n  p=1\n  awk "$p"'${REST}'\n  p='${LONG}'\n  awk "$p"\ndone\n`,
  ],
  ["a value that comes later", `${oneOf("p", 1, 2)}awk "$p"'${REST}'\np='${LONG}'\nawk "$p"\n`],
  ["input that read stores without a name", heredoc("\\read", PROGRAM)],
  ["a program in a comment", `# awk '\n#${PROGRAM.join("\n#")}\n`],
  ["a program in a heredoc that is data", heredoc("cat >b.sh", [awk(PROGRAM)])],
]) {
  test(`says nothing about ${name}`, () => {
    assert.deepEqual(blocked({}, { "a.test.sh": script }), []);
  });
}

test("quotes, arithmetic and parameter operations before a program do not hide it", () => {
  const before = String.raw`size=$((1 << 4)); (( size << 2 )); echo $((1 << 4))
name="\${1//\'/}" other="\${2:-'}'}" word=\${3#"(" } last="\`echo \"a\"\`"
for ((i = 0; i < 3; i++)); do echo "a # b" $'it\'s' \${#name}; done # it's
if [[ "$1" =~ ^(a|b)$ ]]; then echo "$(case "$1" in a) echo ")" ;; esac)"; fi
case x in (x) echo 1 ;; *) echo \' ;; esac
`.replaceAll(/\\(?=[$`])/gu, "");
  assert.deepEqual(blocked({}, { "a.sh": `${before}${python(PROGRAM)}` }), ["a.sh:7"]);
});

test("a program after a run of unclosed parentheses is found", () => {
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

test("an old program with one of two values is old, and blocks when either value grows", () => {
  const values = (first, second) => [linesOf(first), linesOf(second, "sum")];
  const script = (first, second) => {
    const [a, b] = values(first, second).map((lines) => lines.join("\n"));
    return `${oneOf("p", a, b)}awk "$p"'${REST}'\n`;
  };
  const base = { "a.sh": script(30, 20) };
  assert.deepEqual(blocked(base, { "a.sh": `echo start\n${script(30, 20)}` }), []);
  assert.deepEqual(blocked(base, { "a.sh": "", "b.sh": script(30, 20) }), []);
  assert.deepEqual(blocked(base, { "a.sh": script(30, 15) }), []);
  assert.deepEqual(blocked(base, { "a.sh": script(31, 20) }), ["a.sh:1"]);
  assert.deepEqual(blocked(base, { "a.sh": script(30, 21) }), ["a.sh:30"]);
});

test("a program that a long chain of variables builds is read whole", () => {
  const links = 5_000;
  const chain = Array.from(
    { length: links },
    (_, index) => `v${String(index + 1)}="\${v${String(index)}}\nprint ${String(index)}"\n`,
  );
  const content = `v0='BEGIN { a = 1 }'\n${chain.join("")}awk "$v${String(links)}" "$1"\n`;
  const [program, ...others] = readPrograms({ path: "a.sh", content });
  assert.deepEqual(others, []);
  assert.equal(program.lines.length, links + 1);
});

test("a program in many variables with two values is found once", () => {
  const names = Array.from({ length: 60 }, (_, index) => `p${String(index)}`);
  const values = names.map((name, at) => {
    const previous = at > 0 ? `$${names[at - 1]}$${names[at - 1]}` : "";
    return `if a; then ${name}="x = 1${previous}"; else ${name}="${previous}\ny = 1"; fi\n`;
  });
  const call = `awk "${names.map((name) => `$${name}`).join("")}" "$1"\n`;
  assert.deepEqual(blocked({}, { "a.sh": values.join("") + call }), ["a.sh:1"]);
});

const shortValues = (assign) =>
  Array.from({ length: 40 }, (_, at) => `a && ${assign(`x = ${String(at)}`)}\n`).join("");
for (const [name, script] of [
  [
    "an array",
    `${shortValues((text) => `p=('${text}')`)}a && p=('${DATA}')\nb && p=(1)\nawk "\${p[@]}"\n`,
  ],
  [
    "an array beside another array",
    `o=()\n${shortValues((text) => `o=(-v '${text}')`)}p=('${DATA}')\nb && p=(1)\nawk "\${o[@]}" "\${p[@]}"\n`,
  ],
  ["a variable", `p=1\na && p='${DATA}'\n${shortValues((text) => `p='${text}'`)}awk "$p"\n`],
]) {
  test(`the longest of more than 32 values blocks: ${name}`, () => {
    assert.equal(blocked({}, { "a.sh": script }).length, 1);
  });
}

test("the second longest of more than 32 values blocks", () => {
  const longest = linesOf(50, "longest").join("\n");
  const values = `p='${longest}'\n${shortValues((text) => `p='${text}'`)}a && p='${DATA}'\n`;
  const calls = blocked({}, { "a.sh": `${values}b && p=1\nawk "$p"\n` });
  assert.deepEqual(calls, ["a.sh:1", "a.sh:91"]);
});

const useInOneProgram = (count, assign, refer) => {
  const names = Array.from({ length: count }, (_, index) => `p${String(index).padStart(4, "0")}`);
  return `${names.map(assign).join("")}awk ${names.map(refer).join("")} "$1"\n`;
};
const VARIABLES_WITH_TWO_VALUES = {
  variables: [(name) => oneOf(name, "a = 1", "b = 1"), (name) => `"$${name}"`],
  arrays: [(name) => `${name}=('a = 1')\na && ${name}=('b = 1')\n`, (name) => ` "\${${name}[@]}"`],
};
for (const [name, [assign, refer]] of Object.entries(VARIABLES_WITH_TWO_VALUES)) {
  test(`a program in many ${name} with two values is read in linear time`, () => {
    const scan = (content) => readPrograms({ path: "a.sh", content });
    const contentOfSize = (count) => useInOneProgram(count, assign, refer);
    assertLinearGrowth(name, { scanner: readPrograms, scan, contentOfSize, size: 2_000 });
  });
}

for (const text of ["$((", "((\n", "$(", "(", "${a", "$((a '(' ) ) ", "$((1)) ", "`$((` ", "if "]) {
  test(`a long run of ${JSON.stringify(text)} is read in linear time`, () => {
    const contentOfSize = (count) => text.repeat(count);
    assertLinearGrowth(text, { scanner: parseShellCommands, contentOfSize, size: 4_000 });
  });
}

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

test("a program that moves to another file is old from half of its lines on", () => {
  const program = linesOf(40);
  const base = { "a.sh": awk(program) };
  const keep = (count) => ({
    "a.sh": "",
    "b.sh": awk([...program.slice(0, count), ...linesOf(40 - count, "other")]),
  });
  assert.deepEqual(blocked(base, keep(20)), []);
  assert.deepEqual(blocked(base, keep(19)), ["b.sh:1"]);
});

test("a copy with Windows line ends is the same program", () => {
  const script = awk(linesOf(40));
  assert.deepEqual(blocked({ "a.sh": script.replaceAll("\n", "\r\n") }, { "a.sh": script }), []);
  const continued = `awk -v a=1 \\\r\n  '${DATA}' "$1"\r\n`;
  assert.deepEqual(blocked({}, { "a.sh": continued }), ["a.sh:2"]);
});

test("an exact move comes before a similar program", () => {
  const program = linesOf(40);
  const similar = [...program, "extra = 1"];
  const base = { "a.sh": awk(similar) + awk(program) };
  assert.deepEqual(
    blocked(base, { "b.sh": awk(program), "c.sh": awk([...program, "extra = 2"]) }),
    [],
  );
  const twice = { "a.sh": awk(program), "b.sh": awk(program) };
  assert.deepEqual(blocked(twice, { ...twice, "a.sh": awk(linesOf(40, "sum")) }), []);
});

test("an old program that grows by an added part blocks", () => {
  const program = linesOf(40).join("\n");
  const base = { "a.sh": `awk '${program}' "$1"\n` };
  const more = `more='${linesOf(20, "more").join("\n")}'\nawk '${program}'"$more" "$1"\n`;
  assert.deepEqual(blocked(base, { "a.sh": more }), ["a.sh:1"]);
  const option = `awk -e '${program}' -e 'END { print }' "$1"\n`;
  assert.deepEqual(blocked(base, { "a.sh": option }), ["a.sh:40"]);
});

test("the parts of a program that is cut in several are old, and a copy of a part is new", () => {
  const program = linesOf(80);
  const [first, second] = [program.slice(0, 40), program.slice(40)];
  const base = { "a.sh": awk(program) };
  const cut = awk([...first, "print a"]) + awk(["BEGIN { a = 1 }", ...second]);
  assert.deepEqual(blocked(base, { "a.sh": cut }), []);
  assert.deepEqual(blocked(base, { "a.sh": cut + awk(first) }), ["a.sh:87"]);
  const extend = (count) => awk(first) + awk([...second, ...linesOf(count, "more")]);
  assert.deepEqual(blocked(base, { "a.sh": extend(25) }), []);
  assert.deepEqual(blocked(base, { "a.sh": extend(26) }), ["a.sh:43"]);
});

const share = (common, ...tails) =>
  [
    `common='${common.join("\n")}'`,
    ...tails.map((tail) => `awk "$common"'\n${tail.join("\n")}' "$1"\n`),
  ].join("\n");

test("text that several programs share counts once", () => {
  const common = linesOf(40);
  const [one, two] = [linesOf(40, "one"), linesOf(43, "two")];
  const separate = { "a.sh": awk([...common, ...one]) + awk([...common, ...two]) };
  const start = "BEGIN { a = 1 }";
  assert.deepEqual(
    blocked(separate, { "a.sh": share(common, [start, ...one], [start, ...two]) }),
    [],
  );

  const base = { "a.sh": share(common, one) };
  assert.deepEqual(blocked(base, { "a.sh": share(common, one, ["END { print }"]) }), []);
  assert.deepEqual(blocked(base, { "a.sh": share(common, ["END { print }"], one) }), []);
  assert.deepEqual(blocked(base, { "a.sh": share(common, one, linesOf(26, "new")) }), ["a.sh:83"]);
  const both = { "a.sh": share(common, one, two) };
  assert.deepEqual(blocked(both, { "a.sh": share([...common, "b = 1"], one, two) }), ["a.sh:1"]);
  assert.deepEqual(blocked(both, { "a.sh": share(common, one) }), []);

  const short = { "a.sh": share(linesOf(24), ["{ print 1 }"]) };
  const used = { "a.sh": share(linesOf(24), ["{ print 1 }"], ["{ print 2 }", "END { print 3 }"]) };
  assert.deepEqual(blocked(short, used), []);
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
  const unrelated = { "a.sh": awk(["{ print }"]) };
  const [replaced] = evaluate(unrelated, { "a.sh": awk(PROGRAM) }).blockingFindings;
  assert.match(replaced.message, /embeds a new awk program of 30 /u);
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

for (const [name, lines] of [
  ["a long array", ["words=(a)", `words+=(${"b ".repeat(200_000)})`]],
  ["an array with many values", Array.from({ length: 200_000 }, () => "words=(a)")],
]) {
  test(`a program after ${name} is found`, () => {
    const use = `cat "\${words[@]}"`;
    const script = [`show() { ${use}; }`, ...lines, use, awk(PROGRAM)].join("\n");
    assert.deepEqual(blocked({}, { "a.sh": script }), [`a.sh:${String(lines.length + 3)}`]);
  });
}
