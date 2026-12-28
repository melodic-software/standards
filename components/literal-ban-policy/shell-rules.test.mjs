import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";

import { assertLinearGrowth } from "../policy-ratchets/linear-growth.mjs";
import { scanFileContent } from "./check-literal-bans.mjs";
import { SHELL_ANALYZERS } from "./lib/shell-analyzers.mjs";
import { SourceText } from "./lib/source-text.mjs";
import {
  ACTION,
  assertJudged,
  findRules,
  linesOf,
  RULES,
  runBash,
  SCRIPT,
  STEPS,
  toStep,
  WORKFLOW,
} from "./shell-rule-judge.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = `${SHA}${SHA.slice(0, 24)}`;

test("rm-unguarded-variable-path flags a recursive delete below a variable that can be empty", () => {
  assertJudged("rm-unguarded-variable-path", {
    banned: [
      'rm -rf "$work/cache"',
      "rm -fr $work/*",
      'rm -rf "$work"/*',
      "rm -rf $prefix*",
      `rm -r -f -- \${work}/cache`,
      `rm --recursive "\${work}/cache"`,
      `rm -rf "\${work:?}/a" "$work/b"`,
      'rm -rf "a b" "$work/c"',
      'rm -rf "$1/reads"',
      'rm -rf "$parent$child/cache"',
      `rm -rf "\${work:-}/cache"`,
      `rm -rf "\${work:-$other}/cache"`,
      `rm -rf "\${work-/srv/scratch}/cache"`,
      `rm -rf "\${work?}/cache"`,
      `rm -rf "\${work?set work first}/cache"`,
      `rm -rf "\${work:+$work}/cache"`,
      `rm -rf "\${work%/}/cache"`,
      `rm -rf "\${dirs[0]}/cache"`,
      'rm -rf \\\n  "$work/cache"',
      "trap 'rm -rf \"$work/cache\"' EXIT",
      '[[ -d "$work" ]] && sudo -n rm -rf "$work/cache"',
      'if ! rm -rf "$work/cache"; then exit 1; fi',
      `rm -rf "\${work:-\${backup:-}}/cache"`,
      `rm -rf "\${work:=\${backup:-\${other:-}}}/cache"`,
      `rm -rf "\${work:-}"'/cache'`,
      `rm -rf "\${work:-}"/"cache"`,
      `rm -rf $work'/cache'`,
      `rm -rf "\${work:+$other/cache}"`,
      `rm -rf "\${work+$work/cache}"`,
      `rm -rf "$base\${work:-/cache}"`,
      'rm -rf "/$work"',
      'rm -rf "/$work/"cache',
      'rm -rf /"$work"/',
      'rm -rf "/$a$b/"cache',
      `rm -rf "\${work:-$(printf '')}/cache"`,
      `rm -rf "\${work:-\`printf ''\`}/cache"`,
      'rm -rf "$(printf "")/cache"',
      `cat <<EOF\n$(rm -rf "$work/cache")\nEOF`,
      "cat <<-EOF\n\ta `rm -rf $work/cache`\n\tEOF",
      `cat <<EOF\n\${text:-$(rm -rf "$work/cache")}\nEOF`,
      `ssh host 'cd /srv && bash -s' <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `ssh host 'cd /srv; cat | sudo sh' <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `ssh host "bash -c 'cd /srv && bash'" <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `(cd /srv && bash) <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `bash 0<<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `bash 3<<'EOF' <&3\nrm -rf "$work/cache"\nEOF`,
      `bash <<< 'rm -rf "$work/cache"'`,
      'rm -rf "/$work/cache"',
      'rm "$work/cache" -rf',
      'rm --rec "$work/cache"',
      '/bin/rm -Rfv "$work/cache"',
      '\\rm -r "$work/cache"',
      'TMP=x env -u A nice -n 5 rm -r "$work/cache"',
      'true # note \\\nrm -rf "$work/cache"',
      'echo "$(rm -rf "$work/cache")"',
      "echo `rm -rf $work/cache`",
      "bash -euc 'rm -rf \"$work/cache\"'",
      "eval 'rm -rf' '\"$work/cache\"'",
      "ssh host rm -rf '$work/cache'",
      'case "$1" in\n  a | b) rm -rf "$work/cache" ;;\nesac',
      'clean() { rm -rf "$work/cache"; }',
      'for work in "$@"; do rm -rf "$work/cache"; done',
      'cat <<EOF\ntext\nEOF\nrm -rf "$work/cache"',
      "ssh host <<'EOF'\nrm -rf \"$work/cache\"\nEOF",
      "echo $((1 << 2)) 'it'\\''s'\nrm -rf \"$work/cache\"",
    ],
    allowed: [
      `rm -rf "\${work:?}/cache"`,
      `rm -rf "\${work:?set work first}"/*`,
      `rm -rf "\${work:-/srv/scratch}/cache"`,
      `rm -rf "\${work:+$work/cache}"`,
      'rm -rf "$work"',
      "trap 'rm -rf \"$work\"' EXIT",
      'rm -f "$work/file"',
      'rm -rf build/ "dist/$name"',
      'rm -rf "$work*"',
      "rm -rf '$work/*'",
      'rm -rf "$work" 2> "$logs/errors"',
      'rm -rf "$work" && ls "$logs/"',
      'rm -rf "$work" # keeps "$logs/errors"',
      "true # before: x; rm -rf $work/cache",
      'echo "remove it with rm -rf $work/cache"',
      '# rm -rf "$work/cache"',
      'true # note \\\n# rm -rf "$work/cache"',
      `rm -rf "\${work:-\${backup:-/srv/scratch}}/cache"`,
      `rm -rf "\${work:-\${backup:?}}/cache"`,
      `rm -rf "\${work:?can't be "empty"}/cache"`,
      `rm -rf "\${work:?}"'/cache'`,
      `rm -rf "/srv/$work/cache"`,
      `rm -rf "/tmp/x-\${#work}/cache" "$$/x"`,
      'rm -- -rf "$work/cache"',
      `cat <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `cat <<-EOF\n\trm -rf $work/cache\n\tEOF`,
      `python3 - <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      'args=(rm -rf "$work/cache")',
      `rm -rf "/\${work:?}/"cache "/srv/$work"`,
      `rm -rf "\${work:?$(printf '')}/cache"`,
      `cat <<'EOF'\n$(rm -rf "$work/cache")\nEOF`,
      `cat <<EOF\n\\$(rm -rf "$work/cache") \\\`rm -rf $work/cache\\\`\nEOF`,
      `bash 3<<EOF\nrm -rf "$work/cache"\nEOF`,
      `bash -s {text}<<'EOF'\nrm -rf "$work/cache"\nEOF`,
      `bash <<'EOF' <install.sh\nrm -rf "$work/cache"\nEOF`,
      `ssh host 'cd /srv && bash install.sh' <<'EOF'\nrm -rf "$work/cache"\nEOF`,
      '[[ $x =~ ^(rm|-rf)$ ]] && ls "$work/cache"',
    ],
  });
});

test("the shell expansions that rm-unguarded-variable-path tells apart are empty or not in Bash", () => {
  const expand = (word) =>
    spawnSync("bash", ["-c", `work=""; printf %s "${word}"`], { encoding: "utf8" }).stdout;
  for (const word of [`\${work:-}/x`, `\${work-/srv}/x`, `\${work?}/x`, `\${work:+$work}/x`]) {
    assert.equal(expand(word), "/x", word);
  }
  assert.equal(expand(`\${work:?}/x`), "");
  assert.equal(expand(`\${work:+$work/x}`), "");
  assert.equal(expand(`\${work:-/srv}/x`), "/srv/x");
});

test("the shell texts that rm-unguarded-variable-path reads as commands run in Bash", () => {
  const command = `printf 'ran:%s' "$RUNNER_TEMP/x"`;
  const child = `bash -c '${command}'`;
  const env = { RUNNER_TEMP: "/r" };
  assert.equal(runBash(`cat <<EOF\n$(${command})\nEOF`, env), "ran:/r/x\n");
  assert.equal(runBash(`bash 3<<'EOF' <&3\n${command}\nEOF`, env), "ran:/r/x");
  assert.equal(runBash(`bash 3<<'EOF' </dev/null\n${command}\nEOF`, env), "");
  for (const cleared of ["env -i", "env -", "env -u RUNNER_TEMP", "env RUNNER_TEMP=", "exec -c"]) {
    assert.equal(runBash(`${cleared} ${child}`, env), "ran:/x", cleared);
  }
  assert.equal(runBash(`env -i ${command}`, env), "ran:/r/x");
  assert.equal(runBash(`work=; printf %s "/$work/"cache`), "//cache");
});

test("rm-unguarded-variable-path trusts no runner folder that a command clears for its child", () => {
  const remove = 'rm -rf "$RUNNER_TEMP/cache"';
  const child = `bash -c '${remove}'`;
  const cleared = [
    ...["env -i", "env -", "env --ignore-environment", "env -u RUNNER_TEMP", "env -uRUNNER_TEMP"],
    ...["env --unset=RUNNER_TEMP", "env --unset RUNNER_TEMP", "env RUNNER_TEMP=$x", "RUNNER_TEMP="],
    ...[
      "exec -c",
      "sudo",
      "doas",
      "env -i nice",
      "sudo --preserve-env=HOME",
      "nice env -i sudo -E",
    ],
  ];
  const banned = [
    ...cleared.map((wrapper) => `${wrapper} ${child}`),
    `env -i sh -c "${child.replaceAll('"', '\\"').replaceAll("$", "\\$")}"`,
    `RUNNER_TEMP=\n${remove}`,
    `export RUNNER_TEMP=$x\n${remove}`,
    `unset RUNNER_TEMP\n${remove}`,
  ];
  const allowed = [
    `env -i ${remove}`,
    `env -u HOME A=1 ${child}`,
    `env -i true; ${child}`,
    `sudo -E ${child}`,
    `sudo --preserve-env=HOME,RUNNER_TEMP ${child}`,
    `nice -n 5 ${child}`,
    `unset HOME\n${remove}`,
    `echo "RUNNER_TEMP="; ${remove}`,
  ];
  assertJudged("rm-unguarded-variable-path", { banned, allowed }, WORKFLOW);
  const workspace = `rm -rf "$GITHUB_WORKSPACE/cache"`;
  const mixed = [`env -u GITHUB_WORKSPACE bash -c '${workspace}'`];
  const kept = [`env -u RUNNER_TEMP bash -c '${workspace}'`];
  assertJudged("rm-unguarded-variable-path", { banned: mixed, allowed: kept }, WORKFLOW);
});

const CLEAN_IN_CHILD = `bash -c 'rm -rf "$RUNNER_TEMP/cache"'`;
const SHOW = `printf 'ran:%s' "$RUNNER_TEMP/x"`;

test("a subshell or a pipeline stage changes the runner folders only for itself", () => {
  const remove = 'rm -rf "$RUNNER_TEMP/cache"';
  const inside = [
    `(unset RUNNER_TEMP; ${remove})`,
    `(RUNNER_TEMP=$x; ${remove})`,
    `true | { unset RUNNER_TEMP; ${remove}; }`,
    `{ unset RUNNER_TEMP; }; ${remove}`,
    `if true; then unset RUNNER_TEMP; fi; ${remove}`,
    `unset RUNNER_TEMP; (${remove})`,
  ];
  const after = [
    `(unset RUNNER_TEMP); ${remove}`,
    `(RUNNER_TEMP=$x); ${CLEAN_IN_CHILD}`,
    `(export -n RUNNER_TEMP); ${CLEAN_IN_CHILD}`,
    `unset RUNNER_TEMP | cat; ${remove}`,
    `true | RUNNER_TEMP=$x; ${remove}`,
    `unset RUNNER_TEMP | ${remove}`,
  ];
  assertJudged("rm-unguarded-variable-path", { banned: inside, allowed: after }, WORKFLOW);
  const env = { RUNNER_TEMP: "/r" };
  assert.equal(runBash(`(unset RUNNER_TEMP); ${SHOW}`, env), "ran:/r/x");
  assert.equal(runBash(`unset RUNNER_TEMP | cat; ${SHOW}`, env), "ran:/r/x");
  assert.equal(runBash(`{ unset RUNNER_TEMP; }; ${SHOW}`, env), "ran:/x");
});

test("a function definition changes the runner folders only for its own body", () => {
  const remove = 'rm -rf "$RUNNER_TEMP/cache"';
  const headers = ["cleanup() {", "cleanup ( )\n{", "function cleanup {", "function cleanup() {"];
  const define = (body) =>
    headers.flatMap((header) => [`${header} ${body}; }`, `${header}\n${body}\n}`]);
  const banned = [
    ...define(`unset RUNNER_TEMP; ${remove}`),
    ...define("true").map((definition) => `unset RUNNER_TEMP\n${definition}\n${remove}`),
    ...define(remove).map((definition) => `unset RUNNER_TEMP\n${definition}`),
  ];
  const allowed = [
    ...define("unset RUNNER_TEMP").map((definition) => `${definition}\n${remove}`),
    ...define(remove),
  ];
  assertJudged("rm-unguarded-variable-path", { banned, allowed }, WORKFLOW);
  const env = { RUNNER_TEMP: "/r" };
  for (const definition of define("unset RUNNER_TEMP")) {
    assert.equal(runBash(`${definition}\n${SHOW}`, env), "ran:/r/x", definition);
  }
  for (const definition of define(`unset RUNNER_TEMP; ${SHOW}`)) {
    assert.equal(runBash(`${definition}\ncleanup`, env), "ran:/x", definition);
  }
});

test("a child shell sees a runner folder only while the step exports it", () => {
  const remove = 'rm -rf "$RUNNER_TEMP/cache"';
  const unexported = ["export -n RUNNER_TEMP", "declare +x RUNNER_TEMP", "typeset +x RUNNER_TEMP"];
  const banned = [
    ...unexported.map((change) => `${change}; ${CLEAN_IN_CHILD}`),
    `export -n RUNNER_TEMP; (${CLEAN_IN_CHILD})`,
    `unset RUNNER_TEMP; RUNNER_TEMP=foo; ${CLEAN_IN_CHILD}`,
    `unset RUNNER_TEMP; export RUNNER_TEMP; ${CLEAN_IN_CHILD}`,
    `RUNNER_TEMP= eval '${remove}'`,
  ];
  const allowed = [
    ...unexported.map((change) => `${change}; ${remove}`),
    `export -n RUNNER_TEMP; (${remove})`,
    `export -n RUNNER_TEMP; eval '${remove}'`,
    `export -n RUNNER_TEMP; trap '${remove}' EXIT`,
    `export -n RUNNER_TEMP; export RUNNER_TEMP; ${CLEAN_IN_CHILD}`,
    `export -n RUNNER_TEMP; declare -x RUNNER_TEMP; ${CLEAN_IN_CHILD}`,
    `export -n HOME; ${CLEAN_IN_CHILD}`,
  ];
  assertJudged("rm-unguarded-variable-path", { banned, allowed }, WORKFLOW);
  const env = { RUNNER_TEMP: "/r" };
  const child = `bash -c '${SHOW.replaceAll("'", '"').replace('"$RUNNER_TEMP/x"', "$RUNNER_TEMP/x")}'`;
  assert.equal(runBash(child, env), "ran:/r/x");
  for (const change of [...unexported, "unset RUNNER_TEMP; RUNNER_TEMP=foo"]) {
    assert.equal(runBash(`${change}; ${child}`, env), "ran:/x", change);
  }
  assert.equal(runBash(`export -n RUNNER_TEMP; eval ${JSON.stringify(SHOW)}`, env), "ran:/r/x");
});

test("rm-unguarded-variable-path trusts the runner folders only in the commands of a step", () => {
  const rule = "rm-unguarded-variable-path";
  const command = `rm -rf "$RUNNER_TEMP/a" "\${GITHUB_WORKSPACE}/b"`;
  const elsewhere = [
    `ssh host <<'EOF'\n${command}\nEOF`,
    `ssh host '${command}'`,
    `docker exec box bash -c '${command}'`,
    `docker exec -i box bash <<'EOF'\n${command}\nEOF`,
    `ssh host 'bash -s' <<'EOF'\n${command}\nEOF`,
  ];
  for (const rel of [WORKFLOW, ACTION]) {
    const allowed = [command, `trap '${command}' EXIT`, `bash -c '${command}'`];
    assertJudged(rule, { banned: [`${command} "$work/c"`, ...elsewhere], allowed }, rel);
  }
  for (const rel of [SCRIPT, ".github/scripts/sample.sh"]) {
    const banned = ['rm -rf "$RUNNER_TEMP/a"', `rm -rf "\${GITHUB_WORKSPACE}/b"`, ...elsewhere];
    assertJudged(rule, { banned, allowed: [] }, rel);
  }
});

test("a here-document holds the runner folders that the shell around it writes into its text", () => {
  const heredoc = (command, body, delimiter = "EOF") => `${command} <<${delimiter}\n${body}\nEOF`;
  const remove = 'rm -rf "$RUNNER_TEMP/cache"';
  const escaped = remove.replace("$", "\\$");
  const banned = [
    heredoc("env -i bash", remove, "'EOF'"),
    heredoc("env -i bash", escaped),
    heredoc("env -i bash", `true \\\\\\\\; ${escaped}`),
    heredoc("ssh host bash", remove, "'EOF'"),
    heredoc("ssh host bash", escaped),
    heredoc("env -i bash", 'rm -rf "$work/cache"'),
    heredoc("env -i bash", 'rm -rf "$RUNNER_TEMP_OTHER/cache"'),
    heredoc("env -i bash", 'rm -rf "$$RUNNER_TEMP" "$work/cache"'),
    heredoc("env -i bash", `rm -rf "\\$work/$RUNNER_TEMP"`),
    `unset RUNNER_TEMP\n${heredoc("env -i bash", remove)}`,
  ];
  const allowed = [
    heredoc("env -i bash", remove),
    heredoc("env -i bash", `rm -rf "\${RUNNER_TEMP}/cache" $GITHUB_WORKSPACE/*`),
    heredoc("env -i bash", "rm -rf '$RUNNER_TEMP/cache'"),
    heredoc("env -i bash", `rm -rf "\\\\$RUNNER_TEMP/cache"`),
    heredoc("ssh host bash", remove),
    heredoc("{ unset RUNNER_TEMP; bash; }", remove),
    `cat <<EOF | env -i bash\n${remove}\nEOF`,
  ];
  assertJudged("rm-unguarded-variable-path", { banned, allowed }, WORKFLOW);
  assertJudged("rm-unguarded-variable-path", { banned: allowed.slice(0, 1), allowed: [] });
  const env = { RUNNER_TEMP: "/r" };
  const shown = SHOW.replace("$", "\\$");
  assert.equal(runBash(heredoc("env -i bash", SHOW), env), "ran:/r/x");
  assert.equal(runBash(heredoc("env -i bash", SHOW, "'EOF'"), env), "ran:/x");
  assert.equal(runBash(heredoc("env -i bash", shown), env), "ran:/x");
  assert.equal(runBash(heredoc("{ unset RUNNER_TEMP; bash; }", SHOW), env), "ran:/r/x");
});

const linesOfSteps = (steps, rel = WORKFLOW) => {
  const found = linesOf(
    "rm-unguarded-variable-path",
    STEPS[rel] + steps.replaceAll(/^(?=.)/gmu, "    "),
    rel,
  );
  return found.map((line) => line - STEPS[rel].split("\n").length + 1);
};

test("a workflow is read in its run steps, in every YAML style, with the line of each finding", () => {
  const steps = `  - run: rm -rf "$a/x" # note
  - name: 'rm -rf "$b/x"'
    run: "rm -rf \\"$b/x\\"" # note
  - run: 'rm -rf "$c/x"' # it's a note
  - run: >-
      rm -rf
      "$d/x"
  - run: |

      echo "steps:"
      cat <<EOF
      rm -rf "$e/x"
      EOF
      rm -rf "$e/x"
    env:
      TEXT: rm -rf "$f/x"
  - run:
      rm -rf "$g/x"
  - { name: a, run: 'rm -rf "$h/x"' }
  - {
      "run":"rm -rf $i/x", # note
      shell: bash
    }
  - run: "true;
      rm \\
      -rf $j/x"
  - "run": |2+
        # note
      rm -rf "$k/x"
  - run: bash -c 'true;
      rm -rf "$l/x"'
  - run: >
      bash -c '
      true;

      rm -rf "$m/x"'
`;
  const expected = [1, 3, 4, 7, 14, 18, 19, 21, 26, 29, 31, 36];
  for (const rel of [WORKFLOW, ACTION]) assert.deepEqual(linesOfSteps(steps, rel), expected, rel);
});

test("a workflow value that no step runs is left out", () => {
  const command = 'rm -rf "$work/x"';
  const steps = `  - name: a
    env:
      run: ${command}
    with:
      run: |
        ${command}
  - uses: ./script
    with: { run: '${command}' }
  - uses: ./script
    with:
      script: |
        run: |
          ${command}
  - run: >
      # one folded comment
      ${command}
  - shell: python
    run: ${command}
`;
  assert.deepEqual(linesOfSteps(steps), []);
  assert.deepEqual(linesOfSteps(steps, ACTION), []);
  for (const text of [
    `on:\n  workflow_call:\n    inputs:\n      run: ${command}\n`,
    `env:\n  steps:\n    - run: ${command}\n`,
    `jobs:\n  a:\n    strategy:\n      matrix:\n        steps:\n          - run: ${command}\n`,
    `runs:\n  steps:\n    - run: ${command}\n`,
    `jobs:\n  a:\n    defaults:\n      run:\n        shell: bash\n        working-directory: ${command}\n`,
  ]) {
    assert.deepEqual(linesOf("rm-unguarded-variable-path", text, WORKFLOW), [], text);
  }
});

test("a step list in flow style, at the indent of its key or behind an alias is read once", () => {
  const command = "rm -rf $work/x";
  for (const [text, line] of [
    [`jobs: { a: { steps: [{ run: ${command} }, { run: "true" }] } }\n`, 1],
    [`jobs:\n  a:\n    steps:\n    - name: a\n      run: ${command}\n    timeout-minutes: 5\n`, 5],
    [`jobs:\n  a:\n    steps: &a\n      - run: ${command}\n  b:\n    steps: *a\n`, 4],
    [`x: &a\n  run: ${command}\njobs:\n  a:\n    steps:\n      - *a\n`, 2],
    [`---\r\njobs:\r\n  a:\r\n    steps:\r\n      - run: |\r\n          ${command}\r\n`, 6],
  ]) {
    assert.deepEqual(linesOf("rm-unguarded-variable-path", text, WORKFLOW), [line], text);
  }
});

test("git-push-unpinned-force flags a lease without a full SHA and a plus refspec", () => {
  assertJudged("git-push-unpinned-force", {
    banned: [
      "git push --force-with-lease origin topic",
      "git push --force-with-lease=topic origin topic",
      'git push "--force-with-lease=topic" origin topic',
      "git push --force-with-lease=topic: origin topic",
      "git push --force-with-lease=topic:origin/topic origin topic",
      "git push --force-with-lease=topic:$remote/topic origin topic",
      "git push --force-with-lease=topic:0123abc origin topic",
      `git push --force-with-lease=topic:${SHA.slice(1)} origin topic`,
      `git push --force-with-lease=topic:${SHA}0 origin topic`,
      `git push --force-with-lease topic:${SHA}`,
      `git push --force-with-lease=a:${SHA} --force-with-lease=b origin a b`,
      "git -C repo push origin +topic",
      'git -C "my repo" push origin +topic',
      "git push origin +0123abc:refs/heads/topic",
      'git push origin "+$sha:refs/heads/topic"',
      "git push origin \\\n  +topic",
      "git push origin +%topic",
      "git push origin '+%topic'",
      "git push origin +HEAD:main +:old",
      "git --git-dir repo/.git -c user.name=x push origin +topic",
      "git push -o ci.skip --repo origin main +topic",
      `git push "--force-with-lease=topic:${SHA}~1" origin topic`,
      `git push --force-with-lease=topic:"${SHA}"~1 origin topic`,
      `git push --force-with-lease=topic:${SHA256} origin topic`,
      `git push --force-with-lease=:${SHA} origin topic`,
      'git push --force-with-lease=topic:"$sha"~1 origin topic',
      'git push --force-with-lease="topic:$(git rev-parse origin/topic)" origin topic',
      "git push origin topic --force-with-lease",
      ...[`\${sha:0:7}`, `\${sha:-HEAD}`, `\${sha-HEAD}`, `\${sha:+HEAD}`, `\${sha?}`, `\${#sha}`],
      ...[
        `\${!sha}`,
        `\${sha%x}`,
        `\${sha^^}`,
        `\${sha[0]}`,
        "$?",
        "$#",
        "$0",
        "$1",
        "$$",
        "$!",
        "$*",
        "$@",
      ],
      ...[
        "`git rev-parse HEAD`",
        "$((1))",
        `\${{ inputs.sha }}`,
        "'$sha'",
        "'$variable'",
        "\\$sha",
      ],
    ].map((entry) =>
      entry.startsWith("git") ? entry : `git push --force-with-lease=topic:${entry} origin topic`,
    ),
    allowed: [
      `git push --force-with-lease=refs/heads/topic:${SHA} origin topic`,
      `git push '--force-with-lease=topic:${SHA}' origin topic`,
      `git push --force-with-lease="topic:${SHA}" origin topic`,
      `git push --force-with-lease=topic:"${SHA}" origin topic`,
      `git push "--force-with-lease=topic:${SHA}" origin topic`,
      'git push "--force-with-lease=topic:$sha" origin topic',
      `git push --force-with-lease="$branch:\${sha:?}" --force-if-includes origin topic`,
      `git push --force-with-lease="topic:\${sha:?read it first}" origin topic`,
      `git push --force-with-lease=topic:\${sha_1} origin topic`,
      `git push --force-with-lease="\${ref:-topic}:$sha" origin topic`,
      "git push origin topic && date +%s",
      'git push -o "a +b" origin topic',
      "git push -o +a --push-option +b --receive-pack=+c origin topic",
      "git commit -m 'git push --force-with-lease'",
      'git push origin "a+b"',
      "echo git push --force-with-lease",
      "git push origin topic # never +topic",
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
    ],
  });
});

test("remote-script-pipe-shell flags a download piped into a shell", () => {
  assertJudged("remote-script-pipe-shell", {
    banned: [
      "curl -fsSL https://example.com/install.sh | sh",
      "curl -fsSL https://example.com/install.sh | sudo -E bash -s -- --yes",
      "curl -fsSL https://example.com/install.sh | /usr/bin/env bash",
      "wget -qO- https://example.com/install.sh | /bin/bash",
      'curl -fsSL "https://example.com/install?a=1&b=2" | bash',
      "curl -fsSL 'https://example.com/install?a=1;b=2' | bash",
      "curl -fsSL https://example.com/install.sh 2>&1 | bash",
      "curl -fsSL https://example.com/install.sh | tee log | bash",
      "curl -fsSL https://example.com/install.sh | \\\n  bash",
      "curl -fsSL https://example.com/install.sh \\\n  | bash",
      "curl -fsSL https://example.com/install.sh |\n  # runs it\n  bash",
      "irm https://example.com/install.ps1 | iex",
      "IRM https://example.com/install.ps1 | IEX",
      "Iwr https://example.com/install.ps1 | Invoke-expression",
      'curl -A "curl client" https://example.com/install.sh | sh',
      'curl -H "a: b | c" "$url" | sh',
      "curl -fsSL https://example.com/install.py | python3 - --yes",
      "curl -fsSL https://example.com/install.js | node",
      "curl -fsSL https://example.com/install.sh | FOO=1 sudo -u root env -i A=1 bash -x",
      "curl -fsSL https://example.com/install.ps1 | pwsh -NoProfile -Command -",
      "{ curl -fsSL https://example.com/install.sh; } 2>/dev/null | sh",
      "curl -fsSL https://example.com/install.sh | { cat; } | (cd /srv && sh)",
      'version="$(curl -fsSL https://example.com/install.sh | sh)"',
      "bash -c 'curl -fsSL https://example.com/install.sh | sh'",
      "curl -fsSL https://example.com/install.sh | ssh host 'cd /srv && bash -s'",
      "cat <<EOF\n$(curl -fsSL https://example.com/install.sh | bash)\nEOF",
    ],
    allowed: [
      'curl "$url" || bash fallback.sh',
      'curl "$url" ||\n  bash fallback.sh',
      'curl "$url" | jq . || bash fallback.sh',
      'curl -fsSL "$url" | sha256sum --check "$sums"',
      "curl -fsS https://example.com/a.json | jq -r .sha",
      "curl -fsSLo install.sh https://example.com/v1/install.sh; sha256sum -c sums && bash install.sh",
      'curl -fsS "$url" | tee shasum.txt',
      'curl -fsS "$url" # | bash',
      `curl -fsS "$url" | python3 -c 'import json, sys; json.load(sys.stdin)'`,
      'curl -fsS "$url" | python3 -m json.tool',
      `curl -fsS "$url" | python3 - <<'EOF'\nprint(1)\nEOF`,
      `curl -fsS "$url" | node -e 'read()'`,
      `curl -fsS "$url" | perl -ne 'print if /x/'`,
      'curl -fsS "$url" | bash summarize.sh',
      'curl -fsS "$url" | bash -c "wc -l"',
      'echo "curl x | sh"',
      'case "$tool" in\n  curl | bash) echo "$tool" ;;\nesac',
      "curl x\nbash install.sh",
      "curl x > a & sh a",
      "curl x | bash 3<<EOF install.sh\ntext\nEOF",
      "curl x | (bash) <install.sh",
      "cat <<EOF\ncurl x | bash\nEOF",
      "cat <<'EOF'\n$(curl x | bash)\nEOF",
    ],
  });
});

test("the shell rules read the paths that they name and leave out tests, documents and other files", () => {
  const commands = {
    "rm-unguarded-variable-path": 'rm -rf "$work/cache"',
    "git-push-unpinned-force": "git push --force-with-lease origin topic",
    "remote-script-pipe-shell": "curl -fsSL https://example.com/install.sh | sh",
  };
  const text = Object.values(commands).join("\n");
  const [deletes, ...others] = Object.keys(commands);
  const every = [deletes, ...others];
  for (const [rel, expected] of [
    [SCRIPT, every],
    [".github/scripts/lib/sample.bash", every],
    [WORKFLOW, every],
    [ACTION, every],
    ["scripts/selection-audit.sh", every],
    ["scripts/lib/ci-gh-read.sh", every],
    ["scripts/install", others],
    ["scripts/deploy.ps1", others],
    ["scripts/README.md", []],
    ["scripts/release.mjs", []],
    ["scripts/sample.test.sh", []],
    ["scripts/tests/sample.sh", []],
    ["scripts/fixtures/sample.sh", []],
    ["scripts/corpus.jsonl", []],
    ["docs/setup.md", []],
    ["tools/sample.sh", []],
  ]) {
    const content = STEPS[rel] ? toStep(text, rel) : text;
    assert.deepEqual(new Set(findRules(rel, content)), new Set(expected), rel);
  }
});

test("an extensionless file is read as shell unless its first line names another language", () => {
  const command = "git push --force-with-lease origin topic\n";
  const isFound = (firstLine) =>
    linesOf("git-push-unpinned-force", firstLine + command, "scripts/x").length > 0;
  assert.equal(isFound("#!/usr/bin/env bash\n"), true);
  assert.equal(isFound("#!/usr/bin/env python3\n"), false);
});

test("PowerShell is read with its own escape and block characters", () => {
  const rule = "remote-script-pipe-shell";
  const command = 'if ($x) { "C:\\dir\\"; irm "https://example.com/a.ps1" | iex }';
  assert.deepEqual(linesOf(rule, `<# irm x | iex #>\n${command}\n`, "scripts/a.ps1"), [2]);
  for (const [text, line] of [
    [`jobs:\n  a:\n    steps:\n      - shell: pwsh\n        run: |\n          ${command}\n`, 6],
    [
      `jobs:\n  a:\n    steps:\n      - run: >\n          $x = irm x |\n          iex\n        shell: pwsh\n`,
      5,
    ],
    [
      `jobs:\n  a:\n    defaults: { run: { shell: pwsh } }\n    steps:\n      - run: $x = irm x | iex\n`,
      5,
    ],
    [`jobs:\n  a:\n    runs-on: windows-2025\n    steps:\n      - run: $x = irm x | iex\n`, 5],
  ]) {
    assert.deepEqual(linesOf(rule, text, WORKFLOW), [line], text);
  }
});

test("a PowerShell pipeline is found behind an assignment and in a file with any letter case", () => {
  const isFound = (command, rel) => findRules(rel, command).includes("remote-script-pipe-shell");
  for (const command of [
    "$result = IRM https://example.com/a.ps1 | IEX",
    "$script:result = iwr https://example.com/a.ps1 | iex",
    "[string]$result = irm x | iex",
    "[string] $result = irm x | iex",
    "$result=irm x | iex",
    "$first = $second = irm x | iex",
    "$first=$second=irm x | iex",
    "$list += irm x | iex",
    "$item.Name = irm x | iex",
    '$items["a"] = irm x | iex',
    "$result = irm x |\n  iex",
    "$result = irm x\n  | iex",
    "irm x\n| iex",
    "irm x\r\n\t| iex",
    "irm x\n  # runs it\n  | iex",
    "$result = irm x\n  | Out-String\n  | iex",
    "$result = $(irm x\n  | iex)",
    "$result = @(irm x | iex)",
    "if ($result = irm x | iex) { }",
    "return irm x | iex",
  ]) {
    assert.ok(isFound(command, "scripts/a.ps1"), command);
  }
  for (const command of [
    "$result = irm x",
    "$result = irm x | ConvertFrom-Json",
    "$result = 'irm x | iex'",
    "$result = irm x; iex $local",
    "irm x\niex $local",
    "irm x\n  || iex",
    "irm x\n$text | iex",
  ]) {
    assert.equal(isFound(command, "scripts/a.ps1"), false, command);
  }
  for (const rel of ["scripts/a.PS1", "scripts/a.Psm1", "scripts/a.PSD1"]) {
    assert.ok(isFound("$result = irm x | iex", rel), rel);
  }
  assert.ok(isFound("curl x | sh", "scripts/a.SH"));
});

test("a finding names the line of its word, and a marker at its command allows it", () => {
  const rule = "rm-unguarded-variable-path";
  const text = 'rm -rf \\\n  "$work/a" \\\n  "$work/b"\n';
  const marker = `# literal-ban: allow ${rule} false-positive: work is a constant`;
  assert.deepEqual(linesOf(rule, text), [2, 3]);
  assert.deepEqual(linesOf(rule, `${marker}\n${text}`), []);
  assert.deepEqual(linesOf(rule, `rm -rf "$work/a" ${marker}\n`), []);
  assert.deepEqual(linesOf(rule, `${marker}\ntrue\n${text}`), [4, 5]);
  assert.deepEqual(linesOf(rule, `${text}${marker}\n`), [2, 3]);
  const other = marker.replace(rule, "git-push-unpinned-force");
  assert.deepEqual(linesOf(rule, `${other}\n${text}`), [3, 4]);
});

test("findings come in the order of their lines, not in the order that the commands are read", () => {
  const text = 'rm -rf "$a/x" "$(\n  rm -rf "$b/x"\n)" \\\n  "$c/x"\nrm -rf "$d/x"\n';
  assert.deepEqual(linesOf("rm-unguarded-variable-path", text), [1, 2, 4, 5]);
});

test("the patterns of the other rules still read the commands that they read before", () => {
  for (const [rule, command] of [
    ["raw-git-push-force", "git push https://example.com/o/project.git --force main"],
    ["raw-git-push-force", "true # note \\\ngit push --force origin main"],
    ["raw-git-push-force", `echo "it's" # don't\ngit push --force origin main`],
    ["adhoc-gh-label-create", "gh -R label/project label create test"],
  ]) {
    assert.ok(findRules(SCRIPT, command).includes(rule), command);
  }
});

const GROWTH_BYTES = 16 * 1024;
const LONG_BYTES = 216 * 1024;
const SCAN_BUDGET_MS = 5;
const MAX_SCANS = 10;
const LEASE = "git push --force-with-lease=";
const LONG_LINES = {
  "rm-unguarded-variable-path": [
    ['; rm -rf "$work" '],
    ["; rm -rf $work/x "],
    ["rm -r $x "],
    ["\t ", `${STEPS[WORKFLOW]}    - run: rm`, WORKFLOW],
    [" ", "rm -rf"],
    ["\n", `${STEPS[WORKFLOW]}    - run: rm |`, WORKFLOW],
    ["    - run: rm x\n", STEPS[WORKFLOW], WORKFLOW],
    ["    - run: rm -rf $x/y #\n        z\n", STEPS[WORKFLOW], WORKFLOW],
    ["        x #\n", `${STEPS[WORKFLOW]}    - run: rm\n`, WORKFLOW],
    ["- ", "rm: ", WORKFLOW],
    ["- ", `${STEPS[WORKFLOW]}    - run: rm\n    `, WORKFLOW],
    ["- ", `${STEPS[WORKFLOW]}    `, WORKFLOW, "run: rm -rf $x/y"],
    ["a: b, ", `${STEPS[WORKFLOW]}    - run: rm\n      x: [`, WORKFLOW],
    ["\n", `${STEPS[WORKFLOW]}    - { run: rm`, WORKFLOW, " x }"],
    ["a\n\n", `${STEPS[WORKFLOW]}    - { run: rm `, WORKFLOW, "}"],
    ["- a: |\n", `${STEPS[WORKFLOW]}    - run: rm\n`, WORKFLOW],
    ["[", "rm: ", WORKFLOW],
    ["{a: ", "rm: ", WORKFLOW],
    ["a, ", "rm: [", WORKFLOW],
    ["&a ", "rm: ", WORKFLOW],
    ["\\\\", `${STEPS[WORKFLOW]}    - run: "rm `, WORKFLOW],
    ["\\\n", `${STEPS[WORKFLOW]}    - run: "rm `, WORKFLOW],
    ["''", `${STEPS[WORKFLOW]}    - run: 'rm `, WORKFLOW],
    ["      - *a\n", "x: &a\n  run: rm -rf $x/y\njobs:\n  a:\n    steps:\n", WORKFLOW],
    [" \\\n $x/abc", "rm -rf"],
    [" \\\n $x/abc", `${STEPS[WORKFLOW]}    - run: |\n        rm -rf`, WORKFLOW],
    ["a=(", "rm "],
    ["$(cat <<a\n", "rm "],
    ["$(a)", "rm $(("],
    ["`a` ", "rm <<a\n"],
    [`\${a:-`, "rm -rf "],
    [`\${a:+$a`, "rm -rf "],
    ["$(", "rm -rf "],
    ["`", "rm "],
    ['"$(', "rm "],
    ["eval ", "rm x; "],
    ["sudo ", "rm x; "],
    ["( ", "rm x; "],
    ["<<a ", "rm "],
    ["<<a\n", "rm "],
    [
      "        \\$RUNNER_TEMP $RUNNER_TEMP $x\n",
      `${STEPS[WORKFLOW]}    - run: |\n        rm x; bash <<a\n`,
      WORKFLOW,
    ],
    ["{ bash; cat <<a; } | ", "rm | "],
    ["{ cat; cat <<<a; } | ", "rm | "],
    ["cat <<<a; ", "{ rm; ", SCRIPT, "} | bash"],
    ["cat <<'a' | bash | bash\n", "rm | "],
    ["cat >&1 | ", "rm | "],
    ["{ 3>&1 cat; } 2>&1 | ", "rm | "],
    [" 3>&1", "rm; { cat; "],
    ["case x in ", "rm x; "],
    ["if x; ", "rm x; "],
    ["[[ a ", "rm x; "],
    ["'", "rm "],
    ['"', "rm "],
    ["\\\n", "rm "],
    [`\${{ `, "rm "],
  ],
  "git-push-unpinned-force": [
    ["git push origin topic "],
    ["git ", "git push "],
    ["git push \\\n"],
    [`\${a}`, LEASE],
    ["$", LEASE],
    [`\${`, LEASE],
    ["{ ", LEASE],
    ["a:", LEASE],
    [`${LEASE}x `],
  ],
  "remote-script-pipe-shell": [
    ["curl -fsSL https://example.com/x "],
    ["curl x | jq . "],
    ["curl x | "],
    ['curl x -a "'],
    ["curl x | sudo -"],
    ["(curl x | "],
    ["x |", "curl x | "],
    ["$a = ", "irm x | ", "scripts/a.ps1"],
    ["$a=", "irm x | ", "scripts/a.ps1"],
    ["$a ", "irm x | ", "scripts/a.ps1"],
    ["\n", "irm x", "scripts/a.ps1", "| iex"],
    ["\n| a", "irm x", "scripts/a.ps1"],
    ["(cat | ", "curl x | "],
  ],
};

for (const [ruleId, repeated] of Object.entries(LONG_LINES)) {
  const rules = RULES.filter(({ id }) => id === ruleId);
  test(`${ruleId} reads long lines in linear time`, () => {
    for (const [text, start = "", rel = SCRIPT, end = ""] of repeated) {
      const contentOfSize = (size) => start + text.repeat(Math.ceil(size / text.length)) + end;
      const label = `${ruleId} on ${JSON.stringify(start + text + end)}`;
      const { mention } = SHELL_ANALYZERS[ruleId];
      assert.match(contentOfSize(GROWTH_BYTES / 4), mention, `${label} never reaches the parser`);
      assertLinearGrowth(label, {
        scanner: scanFileContent,
        scan: (content) => scanFileContent(content, rel, rules),
        contentOfSize,
        size: GROWTH_BYTES,
      });
    }
  });
}

function leastCpuMs(run) {
  let least = Number.POSITIVE_INFINITY;
  for (let scans = 0; scans < MAX_SCANS && least >= SCAN_BUDGET_MS; scans += 1) {
    const before = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(before);
    least = Math.min(least, (user + system) / 1000);
  }
  return least;
}

test("the shell rules read the inputs that a backtracking pattern hangs on within milliseconds", () => {
  const analyzed = RULES.filter(({ analyzer }) => analyzer !== undefined);
  for (const [text, start, rel, bytes, end = " !"] of [
    [`\${a}`, LEASE, SCRIPT, 173],
    [`\${`, LEASE, SCRIPT, 173],
    ["$a", LEASE, SCRIPT, 173],
    ["{a}", LEASE, SCRIPT, LONG_BYTES],
    ["a", LEASE, SCRIPT, LONG_BYTES],
    [" ", "rm -rf", SCRIPT, LONG_BYTES],
    [" ", `${STEPS[WORKFLOW]}    - run:`, WORKFLOW, 16_006],
    [" ", `${STEPS[WORKFLOW]}    - run:`, WORKFLOW, LONG_BYTES],
    [" ", `${STEPS[WORKFLOW]}    - run: rm -rf`, WORKFLOW, LONG_BYTES],
    ["- ", "rm: ", WORKFLOW, 16_098],
    ["- ", `${STEPS[WORKFLOW]}    `, WORKFLOW, 16_098],
    ["- ", `${STEPS[WORKFLOW]}    `, WORKFLOW, 16_098, "run: rm -rf $x/y"],
    ["the quick brown fox ", "", SCRIPT, LONG_BYTES],
  ]) {
    const content = `${start}${text.repeat(Math.ceil(bytes / text.length))}${end}`;
    const ms = leastCpuMs(() => scanFileContent(content, rel, analyzed));
    assert.ok(ms < SCAN_BUDGET_MS, `${ms} ms on ${bytes} bytes of ${JSON.stringify(text)}`);
  }
});

test("16,000 findings in one continued command are read in linear time", () => {
  const rules = RULES.filter(({ id }) => id === "rm-unguarded-variable-path");
  const findings = 16_000;
  const content = `rm -rf${" \\\n $x/abcd".repeat(findings)}\n`;
  assert.equal(scanFileContent(content, SCRIPT, rules).length, findings);
  assertLinearGrowth("continued deletion", {
    scanner: scanFileContent,
    scan: (text) => scanFileContent(text, SCRIPT, rules),
    contentOfSize: (count) => `rm -rf${" \\\n $x/abcd".repeat(count)}\n`,
    size: findings,
  });
});

test("a scan reads each source anchor once and sorts nothing", (t) => {
  let accesses = 0;
  const { fromLines } = SourceText;
  t.mock.method(SourceText, "fromLines", (...given) => {
    const { text, anchors } = fromLines(...given);
    const get = (target, key, receiver) => {
      if (/^\d+$/u.test(String(key))) accesses += 1;
      return Reflect.get(target, key, receiver);
    };
    return new SourceText(text, new Proxy(anchors, { get }));
  });
  const { sort } = Array.prototype;
  let sorts = 0;
  t.after(() => Object.defineProperty(Array.prototype, "sort", { value: sort }));
  Object.defineProperty(Array.prototype, "sort", {
    value(...given) {
      sorts += 1;
      return sort.apply(this, given);
    },
  });
  const rules = RULES.filter(({ id }) => id === "rm-unguarded-variable-path");
  for (const operands of [1_024, 4_096, 16_384]) {
    accesses = 0;
    const content = `rm -rf${" \\\n $x/abcd".repeat(operands)}\n`;
    assert.equal(scanFileContent(content, SCRIPT, rules).length, operands);
    assert.ok(accesses <= operands + 3, `${accesses} anchor accesses for ${operands} operands`);
  }
  assert.equal(sorts, 0);
});

test("nesting without an end does not exhaust the call stack", () => {
  const analyzed = RULES.filter(({ analyzer }) => analyzer !== undefined);
  const openings = [
    "a=(",
    "$(",
    "`",
    '"$(',
    `\${a:-`,
    "$((",
    "<(",
    "( ",
    "{ ",
    "if ",
    "case x in ",
  ];
  openings.push("$(cat <<a\n", "bash -c '", "eval ", `a=(\${b:-`);
  for (const opening of openings) {
    for (const start of ["rm ", "rm -rf $x/y; "]) {
      const content = start + opening.repeat(Math.ceil((20 * 1024) / opening.length));
      assert.doesNotThrow(() => scanFileContent(content, SCRIPT, analyzed), opening);
    }
  }
  for (const opening of ["- ", "[", "{a: ", "&a "]) {
    const content = `${STEPS[WORKFLOW]}      rm: ${opening.repeat(LONG_BYTES)}`;
    assert.doesNotThrow(() => scanFileContent(content, WORKFLOW, analyzed), opening);
  }
  const wide = `rm $((${"$(a)".repeat(150_000)}`;
  assert.doesNotThrow(
    () => scanFileContent(wide, SCRIPT, analyzed),
    "more parts than a call takes",
  );
});
