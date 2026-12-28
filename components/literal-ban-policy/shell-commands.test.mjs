import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { LAUNCHER_CASES } from "./shell-launcher-cases.mjs";
import { ACTION, assertJudged, linesOf, runBash, SCRIPT, WORKFLOW } from "./shell-rule-judge.mjs";

test("raw-git-push-force reads force options only on the push command", () => {
  assertJudged("raw-git-push-force", {
    banned: ["git -C 'my repo' push -uf", "git push -fu origin x", "git push origin --force"],
    allowed: [
      "git push --force-with-lease --force-if-includes",
      "git push -o -f --push-option --force",
      "git push -- --force -f",
      "git push --force=yes",
      "git push --f",
      "git push -oflag",
      "echo git push -f",
      "git -C push status --force",
    ],
  });
});

test("adhoc-gh-label-create skips option values and stops at the subcommand", () => {
  assertJudged("adhoc-gh-label-create", {
    banned: ["gh --hostname host -R a/b label --repo c/d create x", "gh label -Ra/b create x"],
    allowed: ["gh label list | grep create", "gh -R label list", "echo gh label create x"],
  });
});

test("issue-title-bracket-prefix checks the title argument of issue creation", () => {
  assertJudged("issue-title-bracket-prefix", {
    banned: [
      'gh --repo a/b issue -R c/d create --body ok -t "[CI] fix" --web',
      'gh issue create --title="[a_1-b] fix"',
      "gh issue create --title='[CI] fix'",
      "gh issue create -t='[CI] fix'",
    ],
    allowed: [
      "gh issue create --title 'fix [CI]' --body '[CI] fix'",
      "gh issue create --body '--title' '[CI] fix'",
      "gh issue create -- -t '[CI] fix'",
      "gh issue create -t '=[CI] fix'",
      "gh issue create --t '[CI] fix'",
      "gh issue create --title '[two words] fix'",
      "gh issue edit 1 -t '[CI] fix'",
    ],
  });
});

test("git-no-verify-in-automation separates options and assignments from data", () => {
  assertJudged("git-no-verify-in-automation", {
    banned: [
      "git --no-verify commit",
      "git -C repo commit -m fix --no-verify",
      "git rebase -m --no-verify",
      "git push origin --no-verify",
      "LEFTHOOK=0",
      "A=1 LEFTHOOK=0 git push",
      "env -i LEFTHOOK=0 git push",
      'export LEFTHOOK="0"',
      "declare -x LEFTHOOK=0",
    ],
    allowed: [
      'git commit -m "--no-verify"',
      "git commit --message --no-verify",
      "git merge -m --no-verify topic",
      "git -C --no-verify status",
      "git push -o --no-verify",
      "git push -- --no-verify",
      "git -- --no-verify",
      "echo LEFTHOOK=0",
      "git commit -m LEFTHOOK=0",
      "LEFTHOOK=01 git push",
    ],
  });
  assertJudged(
    "git-no-verify-in-automation",
    {
      banned: ["$env:LEFTHOOK = 0", '$env:LEFTHOOK = "0"', "$env:LEFTHOOK='0'"],
      allowed: ["$env:LEFTHOOK = 1", "Write-Output '$env:LEFTHOOK = 0'", "'$env:LEFTHOOK = 0'"],
    },
    "scripts/a.ps1",
  );
});

test("git-no-verify-in-automation checks writes to the runner environment", () => {
  assertJudged("git-no-verify-in-automation", {
    banned: [
      'echo "LEFTHOOK=0" >> "$GITHUB_ENV"',
      "printf 'LEFTHOOK=0\\n' >> $GITHUB_ENV",
      `printf "%s\\n" LEFTHOOK=0 > "\${GITHUB_ENV}"`,
      'tee -a "$GITHUB_ENV" LEFTHOOK=0',
      'tee -a "$GITHUB_ENV" <<< "LEFTHOOK=0"',
      'tee -a "$GITHUB_ENV" <<EOF\nOTHER=1\nLEFTHOOK=0\nEOF',
      "cat <<'EOF' >> $GITHUB_ENV\nLEFTHOOK=0\nEOF",
      'echo LEFTHOOK=0 | tee -a "$GITHUB_ENV"',
    ],
    allowed: [
      'echo "LEFTHOOK=0"',
      'echo "LEFTHOOK=0" >> log',
      "echo LEFTHOOK=0 >> '$GITHUB_ENV'",
      'echo LEFTHOOK=01 >> "$GITHUB_ENV"',
      'echo OTHER_LEFTHOOK=0 >> "$GITHUB_ENV"',
      'echo LEFTHOOK=0 < "$GITHUB_ENV"',
      'tee -a log <<< "LEFTHOOK=0"',
      'echo LEFTHOOK=0 >log | tee -a "$GITHUB_ENV"',
    ],
  });
  assertJudged(
    "git-no-verify-in-automation",
    {
      banned: [
        'Add-Content -Path "$env:GITHUB_ENV" -Value "LEFTHOOK=0"',
        "Set-Content $env:GITHUB_ENV 'LEFTHOOK=0'",
        "Out-File -FilePath $env:GITHUB_ENV -InputObject 'LEFTHOOK=0'",
        "'LEFTHOOK=0' | Out-File -Append $env:GITHUB_ENV",
      ],
      allowed: ["Add-Content log 'LEFTHOOK=0'", "Write-Output 'LEFTHOOK=0'"],
    },
    "scripts/a.ps1",
  );
});

for (const [id, cases] of Object.entries(LAUNCHER_CASES)) {
  test(`${id} checks launcher commands and leaves option values and lookup operands alone`, () => {
    assertJudged(id, cases);
  });
}

test("broad-process-kill requires a parent option with a value on pkill", () => {
  assertJudged("broad-process-kill", {
    banned: [
      "killall -P 1 node",
      "pkill -f worker",
      "pkill -PIPE worker",
      ...["-PIPE", "-SIGPIPE", "-HUP", "-9"].map((signal) => `pkill -f ${signal} worker`),
      ...["-Pname", "-fPname", "-P ''", "--parent ''", "--parent="].map(
        (flag) => `pkill ${flag} worker`,
      ),
      "pkill -u -P worker",
      "pkill --signal --parent worker",
      "pkill -- -P 1",
      "pkill -P",
      "pkill --P 1",
    ],
    allowed: [
      ...["pkill -fP1 worker", "pkill -f -P 1", 'pkill -P "$pid"', "pkill -P123"],
      ...["pkill -P$pid worker", `pkill -P\${pid} worker`, "pkill -AP123 worker"],
      "pkill -HUP -P12 worker",
      "pkill -9 -fP$pid worker",
      "pkill --parent=1",
      "pkill -u bob --parent 1",
    ],
  });
});

test("shell command findings name the first line and ignore workflow data", () => {
  for (const [id, command] of [
    ["raw-git-push-force", "git push \\\n  --force origin x"],
    ["adhoc-gh-label-create", "gh label \\\n  create x"],
    ["issue-title-bracket-prefix", "gh issue create \\\n  --title '[CI] fix'"],
    ["git-no-verify-in-automation", "git commit \\\n  --no-verify"],
    ["broad-process-kill", "pkill \\\n  -f worker"],
  ]) {
    assert.deepEqual(linesOf(id, `true\n${command}`), [2], id);
    const data = command.replace("\\\n", "");
    assert.deepEqual(linesOf(id, `env:\n  run: ${data}`, WORKFLOW), [], id);
  }
});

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

for (const launcher of ["sudo", "docker exec c"]) {
  test(`find -exec sh inherits the environment left by ${launcher}`, () => {
    const banned = [`${launcher} find . -exec sh -c 'rm -rf "$RUNNER_TEMP/x"' \\;`];
    assertJudged("rm-unguarded-variable-path", { banned, allowed: [] }, WORKFLOW);
  });
}

test("the workflow step expands runner folders in direct find -exec arguments", () => {
  const allowed = ['sudo find . -exec rm -rf "$RUNNER_TEMP/x" \\;'];
  assertJudged("rm-unguarded-variable-path", { banned: [], allowed }, WORKFLOW);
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
