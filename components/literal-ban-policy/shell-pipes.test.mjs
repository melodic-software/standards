import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { assertJudged, linesOf, runBash, WORKFLOW } from "./shell-rule-judge.mjs";

test("hook settings reach the runner environment through groups, redirects and pipes", () => {
  const rule = "git-no-verify-in-automation";
  assertJudged(rule, {
    banned: [
      `printf 'LEFTHOOK=0\\n' >> "\${GITHUB_ENV:?}"`,
      '{ echo "LEFTHOOK=0"; echo A=1; } >> "$GITHUB_ENV"',
      '( echo "LEFTHOOK=0" ) >> "$GITHUB_ENV"',
      'if true; then echo "LEFTHOOK=0"; fi >> "$GITHUB_ENV"',
      'cat <<EOF | tee -a "$GITHUB_ENV"\nLEFTHOOK=0\nEOF',
      'echo LEFTHOOK=0 | tee log | tee -a "$GITHUB_ENV"',
      '{ echo LEFTHOOK=0; } | tee -a "$GITHUB_ENV"',
      `printf 'LEFTHOOK=0\\n' | tee -a "\${GITHUB_ENV:?}"`,
      'echo LEFTHOOK=0 | cat >> "$GITHUB_ENV"',
    ],
    allowed: [
      "echo LEFTHOOK=0",
      "echo LEFTHOOK=0 | tee log",
      '{ echo LEFTHOOK=0 >log; echo A=1; } >> "$GITHUB_ENV"',
      '{ echo LEFTHOOK=0; } >log | tee -a "$GITHUB_ENV"',
      'echo LEFTHOOK=0 | tee log >other | tee -a "$GITHUB_ENV"',
      'echo LEFTHOOK=0 | tee -a "$GITHUB_ENV" <other',
      'echo LEFTHOOK=0 | echo A=1 | tee -a "$GITHUB_ENV"',
      'echo LEFTHOOK=0 2>> "$GITHUB_ENV"',
      'echo LEFTHOOK=0 >> "$GITHUB_ENV" >other',
      `echo LEFTHOOK=0 >> '\${GITHUB_ENV:?}'`,
    ],
  });
  assertJudged(
    rule,
    {
      banned: [`echo LEFTHOOK=0 >> \${{ github.env }}`],
      allowed: [`echo LEFTHOOK=0 >> \${{ github.output }}`],
    },
    WORKFLOW,
  );
  assert.deepEqual(linesOf(rule, '{\n  echo LEFTHOOK=0\n} >> "$GITHUB_ENV"'), [2]);
});

test("PowerShell environment writers accept a value or a pipeline of strings", () => {
  assertJudged(
    "git-no-verify-in-automation",
    {
      banned: [
        "Add-Content $env:GITHUB_ENV 'LEFTHOOK=0'",
        '"A=1","LEFTHOOK=0" | Add-Content $env:GITHUB_ENV',
        '@("A=1","LEFTHOOK=0") | Add-Content $env:GITHUB_ENV',
        '"LEFTHOOK=0" | Tee-Object -Append $env:GITHUB_ENV',
        '"LEFTHOOK=0" | Tee-Object -FilePath $env:GITHUB_ENV',
        '"LEFTHOOK=0" | ac $env:GITHUB_ENV',
        "ac $env:GITHUB_ENV 'LEFTHOOK=0'",
      ],
      allowed: [
        '"A=1","LEFTHOOK=01" | Add-Content $env:GITHUB_ENV',
        '@("A=1","LEFTHOOK=01") | Add-Content $env:GITHUB_ENV',
        '"LEFTHOOK=0" | Tee-Object -FilePath log',
        '"LEFTHOOK=0" | ac log',
        "ac '$env:GITHUB_ENV' 'LEFTHOOK=0'",
      ],
    },
    "scripts/a.ps1",
  );
});

const toHeredoc = (command) => `${command}\nrm -rf "$work/cache"\nEOF`;

test("a here-document is read as commands only where its text reaches a shell", () => {
  const banned = [
    "bash 00<<'EOF'",
    "bash 03<<'EOF' <&3",
    "bash 3<<'EOF' <&03",
    "bash 3<<'EOF' 00<&3",
    "{ echo start; bash; } <<'EOF'",
    "{ cat | tee log | bash; } <<'EOF'",
    "{ cat - | bash; } <<'EOF'",
    "{ sed 's/a/b/' | bash; } <<'EOF'",
    "{ { cat; } | bash; } <<'EOF'",
    "{ bash -c 'cat' | bash; } <<'EOF'",
    "ssh host 'base64 -d | bash' <<'EOF'",
  ].map(toHeredoc);
  const allowed = [
    "bash 03<<'EOF'",
    "bash <<'EOF' 00<install.sh",
    "{ cat >log; echo ls | bash; } <<'EOF'",
    "{ printf ls | bash; } <<'EOF'",
    "(cat install.sh | bash) <<'EOF'",
    "ssh host 'wc -l; git show HEAD:x.sh | sh' <<'EOF'",
    "{ cat <other | bash; } <<'EOF'",
    "{ sed 's/a/b/' install.sh | bash; } <<'EOF'",
    "{ cat | python3 -c 'read()' | bash; } <<'EOF'",
  ].map(toHeredoc);
  assertJudged("rm-unguarded-variable-path", { banned, allowed });
  assert.equal(runBash("bash 00<<'EOF'\necho ran\nEOF"), "ran\n");
  assert.equal(runBash("bash 03<<'EOF' <&3\necho ran\nEOF"), "ran\n");
  assert.equal(runBash("{ printf 'echo other' | bash; } <<'EOF'\necho ran\nEOF"), "other\n");
  assert.equal(runBash("{ cat | tee /dev/null | bash; } <<'EOF'\necho ran\nEOF"), "ran\n");
  assertJudged("remote-script-pipe-shell", {
    banned: ["curl x | (cat | sh)", "curl x | { gunzip | sh; }"],
    allowed: ["curl x | (echo ls | sh)", "curl x | { cat install.sh | sh; }"],
  });
});

const PRINT_ANSWER = "echo $((6 * 7))";
const ANSWER = "42";

async function assertRunInBash(t, { program, banned, allowed }) {
  const cwd = await mkdtemp(path.join(tmpdir(), "shell-rules-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const isRun = (command) => {
    const { stdout, stderr } = spawnSync("bash", ["-c", program(command)], {
      cwd,
      encoding: "utf8",
    });
    return `${stdout}${stderr}`.split("\n").includes(ANSWER);
  };
  assert.deepEqual(
    banned.filter((command) => !isRun(command)),
    [],
    "not run by Bash",
  );
  assert.deepEqual(allowed.filter(isRun), [], "run by Bash");
}

test("a here-document of a filter is read as commands only where a later shell runs it", async (t) => {
  const banned = [
    "cat <<'EOF' | bash",
    "cat <<EOF | bash",
    "cat <<'EOF' | env sh",
    "sed 's/a/b/' <<'EOF' | bash",
    "cat <<'EOF' | tee log | bash",
    "tee log <<'EOF' | bash",
    "cat <<'EOF' | (cd . && bash)",
    "cat <<'EOF' | { cat; } | bash",
    "{ cat <<'EOF'\n} | bash",
    "{ cat | cat; } <<'EOF' | bash",
    "bash -c 'cat' <<'EOF' | bash",
    "cat 2>/dev/null <<'EOF' | bash",
    "cat 2>&1 <<'EOF' | bash",
    "cat <<'EOF' 2>log | bash",
    "cat <<'EOF' |& bash",
    "cat 3>log <<'EOF' | bash",
    "cat {fd}>log <<'EOF' | bash",
    "cat 3>&1 1>log 1>&3 <<'EOF' | bash",
    "cat >/dev/stdout <<'EOF' | bash",
    "cat >/dev/fd/1 <<'EOF' | bash",
    "cat > >(cat) <<'EOF' | bash",
    "{ cat >&2; } 2>&1 <<'EOF' | bash",
    "{ cat >&3; } 3>&1 >log <<'EOF' | bash",
    "{ cat >&2; } <<'EOF' |& bash",
    "bash -c 'cat >&2' 2>&1 <<'EOF' | bash",
    "cat > >(tee log) <<'EOF' | bash",
    "cat > >(cat | cat) <<'EOF' | bash",
    "cat > >(bash -c 'cat') <<'EOF' | bash",
    "cat > >(cat > >(cat)) <<'EOF' | bash",
    "cat > >(bash >&2) <<'EOF' | bash",
    "cat 2>&1 > >(cat >&2) <<'EOF' | bash",
    "cat &> >(cat) <<'EOF' | bash",
    "cat 3> >(cat) >&3 <<'EOF' | bash",
    "cat 2> >(cat >/dev/null) <<'EOF' | bash",
    "{ cat; } > >(cat) <<'EOF' | bash",
  ];
  const allowed = [
    "cat <<'EOF'",
    "cat <<'EOF' | cat",
    "cat <<'EOF' | bash -c 'cat'",
    "cat <<'EOF' | wc -l | bash",
    "cat <<'EOF' | bash </dev/null",
    "cat <<'EOF' </dev/null | bash",
    "cat <<'EOF' | cat /dev/null | bash",
    "cat <<'EOF'; true | bash",
    "cat >log <<'EOF' | bash",
    "cat <<'EOF' >log | bash",
    "cat >>log <<'EOF' | bash",
    "cat >|log <<'EOF' | bash",
    "cat 1>log <<'EOF' | bash",
    "cat 01>log <<'EOF' | bash",
    "cat &>log <<'EOF' | bash",
    "cat &>>log <<'EOF' | bash",
    "cat >&log <<'EOF' | bash",
    "cat 1<>log <<'EOF' | bash",
    "cat >&- <<'EOF' | bash",
    "cat 3>&1- <<'EOF' | bash",
    "cat 1>&2 <<'EOF' | bash",
    "cat >&2 <<'EOF' |& bash",
    "cat >/dev/stderr <<'EOF' | bash",
    "cat 2>&1 >log <<'EOF' | bash",
    "cat >log 2>&1 <<'EOF' | bash",
    "cat >/dev/null <<'EOF' | bash",
    "tee log >/dev/null <<'EOF' | bash",
    "cat <<'EOF' | cat >log | bash",
    "{ cat; } >log <<'EOF' | bash",
    "{ cat; } 2>&1 >log <<'EOF' | bash",
    "bash -c 'cat' 2>&1 >log <<'EOF' | bash",
    "{ cat >log | bash; } <<'EOF'",
    "{ cat >log; } <<'EOF' | bash",
    "(cat) >log <<'EOF' | bash",
    "cat > >(cat >/dev/null) <<'EOF' | bash",
    "cat > >(cat >/dev/null; echo ls) <<'EOF' | bash",
    "cat > >(cat /dev/null) <<'EOF' | bash",
    "cat > >(wc -l) <<'EOF' | bash",
    "cat > >(cat >log | cat) <<'EOF' | bash",
    "cat > >(bash -c 'cat >/dev/null') <<'EOF' | bash",
    "cat > >(cat > >(cat >/dev/null)) <<'EOF' | bash",
    "cat >log > >(cat) <<'EOF' | bash",
    "cat > >(cat >&2) 2>&1 <<'EOF' | bash",
    "cat 3> >(cat >/dev/null) >&3 <<'EOF' | bash",
    "{ cat; } > >(cat >/dev/null) <<'EOF' | bash",
  ];
  const toText = (command, body) => {
    const [first, ...rest] = command.split("\n");
    return [first, body, "EOF", ...rest].join("\n");
  };
  const toDelete = (command) => toText(command, 'rm -rf "$work/cache"');
  assertJudged("rm-unguarded-variable-path", {
    banned: banned.map(toDelete),
    allowed: allowed.map(toDelete),
  });
  await assertRunInBash(t, {
    program: (command) => toText(command, PRINT_ANSWER),
    banned,
    allowed,
  });
});

test("a here-string of a filter is read as commands only where a later shell runs it", async (t) => {
  const toCommands = (body) => ({
    banned: [
      `cat <<< '${body}' | bash`,
      `cat > >(cat) <<< '${body}' | bash`,
      `cat > >(tee log) <<< '${body}' | bash`,
    ],
    allowed: [`cat <<< '${body}' >log | bash`, `cat > >(cat >/dev/null) <<< '${body}' | bash`],
  });
  assertJudged("rm-unguarded-variable-path", toCommands('rm -rf "$work/cache"'));
  await assertRunInBash(t, { program: (command) => command, ...toCommands(PRINT_ANSWER) });
});

test("a deletion in a here-document that several shells can run is found once", () => {
  const text = toHeredoc("{ bash; cat; } <<'EOF' | { bash; cat; } | bash");
  assert.deepEqual(linesOf("rm-unguarded-variable-path", text), [2]);
});

async function assertDownloadsJudged(t, { banned, allowed }) {
  assertJudged("remote-script-pipe-shell", { banned, allowed });
  await assertRunInBash(t, {
    program: (command) => `curl() { echo '${PRINT_ANSWER}'; }\n${command}`,
    banned,
    allowed,
  });
}

test("remote-script-pipe-shell leaves out a download that is written away from the pipe", async (t) => {
  const banned = [
    "curl x 2>/dev/null | sh",
    "curl x | cat 2>log | sh",
    "curl x | tee log 2>&1 | sh",
    "curl x | cat >/dev/stdout | sh",
    "curl x > >(tee log) | sh",
    "{ curl x | cat; } | sh",
    "{ curl x >log; curl y; } | sh",
    "{ curl x >&2; } 2>&1 | sh",
    "curl x | { cat >&2; } 2>&1 | sh",
    "curl x > >(cat) | sh",
    "curl x > >(sh >&2) | sh",
  ];
  const allowed = [
    "curl x | cat >log | sh",
    "curl x | tee log >/dev/null | sh",
    "curl x | cat 1>&2 | sh",
    "curl x >log | sh",
    "curl x &>log | sh",
    "{ curl x; } >log | sh",
    "{ curl x >log; } | sh",
    "{ curl x | cat >log; } | sh",
    "curl x | { cat >log | sh; }",
    "curl x > >(cat >/dev/null) | sh",
  ];
  await assertDownloadsJudged(t, { banned, allowed });
});

test("remote-script-pipe-shell follows a download through a nested script", async (t) => {
  const banned = [
    "curl x | bash -c 'cat' | sh",
    "curl x | bash -c 'cat; echo ls' | sh",
    "curl x | bash -c 'cat >&2' 2>&1 | sh",
    `curl x | bash -c "bash -c 'cat'" | sh`,
    "curl x | eval 'cat' | sh",
    "curl x | { cat; } | sh",
    "curl x | (cat) | sh",
    "curl x | { cat >/dev/null; curl y; } | sh",
    'curl x | { echo "$(cat)"; } | sh',
    'curl x | { text=$(cat); echo "$text"; } | sh',
    'curl x | { text=$(cat); echo a | sed "s/a/$text/"; } | sh',
    'curl x | while read -r line; do echo "$line"; done | sh',
    "curl x | { cat >saved; cat saved; } | sh",
    "curl x | { cat >saved; echo ls | cat saved; } | sh",
    "curl x | { cat >saved; echo ls | cat <saved; } | sh",
    "curl x | { cat >&2 | true; } 2>&1 | sh",
    "curl x | bash -c 'cat >&2 | cat >log' 2>&1 | sh",
    "curl x | { cat > >(cat >&2) | true; } 2>&1 | sh",
  ];
  const allowed = [
    "curl x | bash -c 'cat >/dev/null' | sh",
    "curl x | bash -c 'cat >/dev/null; echo ls' | sh",
    "curl x | bash -c '{ cat >/dev/null; }' | sh",
    `curl x | bash -c "bash -c 'cat >/dev/null'" | sh`,
    "curl x | eval 'cat >/dev/null' | sh",
    "curl x | { cat >/dev/null; echo 'echo independent'; } | sh",
    "curl x | (cat >/dev/null; printf 'echo independent') | sh",
    "curl x | { cat >/dev/null; echo ls | cat; } | sh",
    "curl x | { cat >/dev/null | cat; } | sh",
    "curl x | { bash -c 'cat >/dev/null'; } | sh",
    "curl x | { cat >&2 | true; } | sh",
    "curl x | { cat | cat >log; } 2>&1 | sh",
    "curl x | { { cat >&2 | true; } 2>&1 | cat >log; } | sh",
  ];
  await assertDownloadsJudged(t, { banned, allowed });
});

test("remote-script-pipe-shell reports a script that is nested too deep to read", () => {
  const nest = (command) => `eval ${JSON.stringify(command)}`;
  const deep = Array.from({ length: 6 }).reduce(nest, "cat");
  assertJudged("remote-script-pipe-shell", { banned: [`curl x | ${deep} | sh`], allowed: [] });
});
