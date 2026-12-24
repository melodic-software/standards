#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT
unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT "${!GIT_CONFIG_KEY_@}" "${!GIT_CONFIG_VALUE_@}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/pre-commit-content.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"

WORK="$(mktemp -d)" || exit 2
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL="$WORK/no-global" GIT_CONFIG_NOSYSTEM=1

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"
# shellcheck source=../lib/real-tool.sh
source "$PLUGIN/lib/real-tool.sh"

SL='/'
FAKE_GHP="ghp_$(printf 'A%.0s' {1..36})"
FAKE_OPENAI="sk-$(printf 'A%.0s' {1..20})"
FAKE_LINUX="${SL}home${SL}alice${SL}projects${SL}demo${SL}src${SL}main.sh"

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name t
  git -C "$REPO" config user.email t@example.invalid
  printf 'line one\nline two\n' >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  git -C "$REPO" commit -q -m seed --no-verify
}

check() {
  local repo="$1" err rc
  shift
  err="$(cd "$repo" && bash "$CHECK" "$@" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

check_without_gitleaks() {
  local repo="$1" err rc
  shift
  err="$(cd "$repo" && PATH="$NO_GL" "$BASH" "$CHECK" "$@" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

rc_of() {
  local got
  got="$(check "$@")"
  printf '%s' "${got%%|*}"
}

HINT='guardrails: remove the secrets or machine-specific paths above from the change (use a placeholder, an environment variable or a portable path), then commit again. Not a fix: an allow marker, moving a secret to an exempt folder, or skipping the hook.'

new_repo
printf 'line one\nline two\nclean addition\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "clean staged text passes" "0|" "$(check "$REPO")"

new_repo
printf 'line one\ntoken=%s\nline two\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a token on an added line blocks, naming that line" "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
printf 'line one\nline two\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a home path on an added line blocks, naming that line" "1|notes.md:3: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

new_repo
printf 'line one\ntoken=%s see %s\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a line holding a token and a home path reports both findings" "1|notes.md:2: machine-specific path (Linux user path detected)
notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
printf 'line one\nline two\n"cwd": "%s"\nsee %s here\n' "${SL}home${SL}runner" "${SL}home${SL}runner${SL}work${SL}demo${SL}demo" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "the hosted runner's home on an added line passes" "0|" "$(check "$REPO")"

new_repo
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
git -C "$REPO" commit -q -m old --no-verify
printf 'line one\ntoken=%s\nclean new line\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a token on an unchanged line does not block" "0|" "$(check "$REPO")"

new_repo
printf 'if x; then\nsee %s here\ncd  %s\nfi\n' "$FAKE_LINUX" "$FAKE_LINUX" >"$REPO/run.sh"
git -C "$REPO" add run.sh
git -C "$REPO" commit -q -m old --no-verify
printf 'if x; then\n  see %s here\nfi\n' "$FAKE_LINUX" >"$REPO/run.sh"
git -C "$REPO" add run.sh
expect "a formatter-only reindent of a path does not block" "0|" "$(check "$REPO")"
printf 'if x; then\n  see %s here\n  cd %s\n  ls %s\nfi\n' "$FAKE_LINUX" "$FAKE_LINUX" "$FAKE_LINUX" >"$REPO/run.sh"
git -C "$REPO" add run.sh
expect "a path whose inner whitespace changed, or added beside a reindent, blocks, naming only those lines" "1|run.sh:3: machine-specific path (Linux user path detected)
run.sh:4: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

new_repo
printf 'if x; then\ntoken=%s\nfi\n' "$FAKE_GHP" >"$REPO/run.sh"
git -C "$REPO" add run.sh
git -C "$REPO" commit -q -m old --no-verify
printf 'if x; then\n  token=%s\nfi\n' "$FAKE_GHP" >"$REPO/run.sh"
git -C "$REPO" add run.sh
expect "a token on a reindented line still blocks" "1|run.sh:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
printf 'brand new token=%s\n' "$FAKE_GHP" >"$REPO/new.txt"
git -C "$REPO" add new.txt
expect "a new file is judged whole" 1 "$(rc_of "$REPO")"

new_repo
printf '*.yml -diff\n' >"$REPO/.gitattributes"
printf 'key: value\ntoken: %s\n' "$FAKE_GHP" >"$REPO/ci.yml"
git -C "$REPO" add .gitattributes ci.yml
expect "a token in a .yml file under a -diff attribute blocks, naming that line" "1|ci.yml:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
new_repo
printf '*.yml -diff\n' >"$REPO/.gitattributes"
printf 'key: value\n' >"$REPO/ci.yml"
git -C "$REPO" add .gitattributes ci.yml
git -C "$REPO" commit -q -m attrs --no-verify
printf 'key: value\nother: %s\n' "$FAKE_GHP" >"$REPO/ci.yml"
git -C "$REPO" add ci.yml
expect "a token added to a changed -diff file blocks, naming that line" "1|ci.yml:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
new_repo
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/blob.bin"
git -C "$REPO" add blob.bin
expect "a token in a file holding a NUL byte blocks" "1|blob.bin:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
expect "--worktree: a token in an untracked file holding a NUL byte blocks" 1 \
  "$(git -C "$REPO" rm -q --cached blob.bin && rc_of "$REPO" --worktree)"

new_repo
printf 'line one\nline two\n\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
{
  printf 'x%.0s' {1..8000}
  printf '\0\ntoken=%s\n' "$FAKE_GHP"
} >"$REPO/late.dat"
printf 'MZ\0\0token=%s' "$FAKE_GHP" >"$REPO/a.bin"
printf '' >"$REPO/empty.md"
printf 'see %s' "$FAKE_LINUX" >"$REPO/tail.md"
git -C "$REPO" add notes.md late.dat a.bin empty.md tail.md
expect "one batch reads text, NUL-holding, empty and unterminated files alike" "1|a.bin:1: secret or credential pattern: GitHub PAT
late.dat:2: secret or credential pattern: GitHub PAT
notes.md:4: secret or credential pattern: GitHub PAT
tail.md:1: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

printf '%s\n' ". '$HERE/hook-stdin.sh'" \
  "hook::read_supports_nchars() { : >'$WORK/one-by-one'; return 1; }" >"$WORK/no-nchars.sh"
check_no_nchars() { BASH_ENV="$WORK/no-nchars.sh" check "$@"; }
expect "without read -N, files are read one by one with the same findings" "1|a.bin:1: secret or credential pattern: GitHub PAT
late.dat:2: secret or credential pattern: GitHub PAT
notes.md:4: secret or credential pattern: GitHub PAT
tail.md:1: machine-specific path (Linux user path detected)
$HINT yes" "$(check_no_nchars "$REPO") $([[ -e "$WORK/one-by-one" ]] && echo yes)"
git -C "$REPO" commit -q -m batch --no-verify
printf 'see %s\n' "$FAKE_LINUX" >>"$REPO/notes.md"
expect "--worktree without read -N reports the same findings" "1|notes.md:5: machine-specific path (Linux user path detected)
$HINT" "$(check_no_nchars "$REPO" --worktree)"

edge_file() {
  {
    printf 'token=%s\n' "$FAKE_GHP"
    printf 'x%.0s' {1..9000}
  } | head -c "$1"
  printf '\0\nkept\n'
}
for edge in "7999 binary" "8000 text"; do
  new_repo
  edge_file "${edge% *}" >"$REPO/edge.dat"
  git -C "$REPO" add edge.dat
  git -C "$REPO" commit -q -m edge --no-verify
  printf 'added\n' >>"$REPO/edge.dat"
  want="0|"
  [[ "$edge" == *binary ]] && want="1|edge.dat:1: secret or credential pattern: GitHub PAT
$HINT"
  expect "--worktree: a NUL at byte ${edge% *} reads as ${edge#* }" "$want" "$(check "$REPO" --worktree)"
  expect "--worktree without read -N: a NUL at byte ${edge% *} reads as ${edge#* }" "$want" "$(check_no_nchars "$REPO" --worktree)"
  git -C "$REPO" add edge.dat
  expect "a staged NUL at byte ${edge% *} reads as ${edge#* }" "$want" "$(check "$REPO")"
  expect "without read -N: a staged NUL at byte ${edge% *} reads as ${edge#* }" "$want" "$(check_no_nchars "$REPO")"
done

new_repo
if printf 'token=%s\n' "$FAKE_GHP" 2>/dev/null >"$REPO/a\"b.txt"; then
  git -C "$REPO" add -- "a\"b.txt"
  expect "a token in a file whose name git quotes blocks" 1 "$(rc_of "$REPO")"
else
  echo "SKIP: this file system refuses a name holding a double quote"
fi
new_repo
if printf 'see %s here\n' "$FAKE_LINUX" 2>/dev/null >"$REPO/a"$'\t'"b.txt"; then
  git -C "$REPO" add -- "a"$'\t'"b.txt"
  expect "a home path in a file whose name holds a tab blocks" 1 "$(rc_of "$REPO")"
else
  echo "SKIP: this file system refuses a name holding a tab"
fi

new_repo
printf 'line one\nline two\nstaged clean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
printf 'line one\nline two\nstaged clean\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
expect "an unstaged token in a partly staged file does not block" "0|" "$(check "$REPO")"
printf 'line one\nline two\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
printf 'line one\nline two\nfixed in the work tree\n' >"$REPO/notes.md"
expect "a staged token blocks though the work tree is fixed" 1 "$(rc_of "$REPO")"

new_repo
mkdir -p "$REPO/tests/fixtures"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/tests/fixtures/sample.env"
printf 'OPENAI_KEY=%s\n' "$FAKE_OPENAI" >"$REPO/.env.example"
git -C "$REPO" add -A
expect "secret exemptions hold: tests/fixtures and .env.example" "0|" "$(check "$REPO")"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/tests/fixtures/path.txt"
git -C "$REPO" add -A
expect "tests/fixtures is still scanned for machine paths" 1 "$(rc_of "$REPO")"

new_repo
mkdir -p "$REPO/docs/conventions" "$REPO/vendor/copies"
printf '# path<TAB>reason\nvendor/copies/\tvendored copies\nlisted.md\tfixture\n' \
  >"$REPO/docs/conventions/guardrails-content-exempt.tsv"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/vendor/copies/tool.sh"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/listed.md"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/unlisted.md"
git -C "$REPO" add docs vendor listed.md unlisted.md
expect "a list not yet on the default branch exempts nothing: all three files flagged" "1|3" \
  "$(
    c="$(check "$REPO")"
    printf '%s|%s' "${c%%|*}" "$(grep -c ':1: machine-specific path' <<<"$c")"
  )"
git -C "$REPO" commit -q -m list --no-verify -- docs
git -C "$REPO" update-ref refs/remotes/origin/main HEAD
git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
expect "a listed file and directory are skipped, an unlisted file is still flagged" \
  "1|unlisted.md:1: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"
git -C "$REPO" rm -q --cached unlisted.md
expect "with only listed paths staged, the commit passes" "0|" "$(check "$REPO")"
printf 'see %s\ntoken=%s\n' "$FAKE_LINUX" "$FAKE_GHP" >"$REPO/listed.md"
git -C "$REPO" add listed.md
expect "a secret in a listed file still blocks, its machine path still exempt" \
  "1|listed.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
mkdir -p "$REPO/docs/conventions" "$REPO/vendor/copies"
printf '# path<TAB>reason\nlegacy.md\tlegacy\n' >"$REPO/docs/conventions/guardrails-content-exempt.tsv"
printf '{"schemaVersion":1,"conventions":{"sourceControl":{"contentScanExempt":["vendor/copies/","auto.md"]}}}\n' >"$REPO/automation.json"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/vendor/copies/tool.sh"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/auto.md"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/legacy.md"
git -C "$REPO" add automation.json docs vendor auto.md legacy.md
expect "automation.json contentScanExempt not yet on origin/HEAD exempts nothing" "1|3" \
  "$(
    c="$(check "$REPO")"
    printf '%s|%s' "${c%%|*}" "$(grep -c ':1: machine-specific path' <<<"$c")"
  )"
git -C "$REPO" commit -q -m auto-exempt --no-verify -- automation.json docs
git -C "$REPO" update-ref refs/remotes/origin/main HEAD
git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
expect "automation.json contentScanExempt wins over legacy tsv on origin/HEAD" \
  "1|legacy.md:1: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"
unread() { grep '^guardrails: this scan exempts no path that conventions.sourceControl.contentScanExempt lists: ' <<<"${1#*|}" | cut -d: -f3-; }
on_default_branch() {
  printf '%s\n' "$1" >"$REPO/automation.json"
  git -C "$REPO" commit -q -m exemptions --no-verify -- automation.json
  git -C "$REPO" update-ref refs/remotes/origin/main HEAD
}
expect "a list that was read gives no notice" "" "$(unread "$(check "$REPO")")"
on_default_branch '{"conventions":{"sourceControl":{"contentScanExempt":["auto.md"]}}'
expect "a list in broken JSON gives a notice that says how to correct it" \
  " automation.json on the default branch does not parse. Not a fix: deleting automation.json or its settings. Fix: correct its JSON." "$(unread "$(check "$REPO")")"
on_default_branch '{"conventions":{"sourceControl":{"contentScanExempt":"auto.md"}}}'
expect "a list of the wrong type gives a notice" yes \
  "$([[ "$(unread "$(check "$REPO")")" == " automation.json on the default branch gives conventions.sourceControl.contentScanExempt a value that is empty, of the wrong type"* ]] && echo yes)"
printf '{"schemaVersion":1}\n' >"$REPO/automation.json"
git -C "$REPO" commit -q -m no-conventions --no-verify -- automation.json
git -C "$REPO" update-ref refs/remotes/origin/main HEAD
expect "automation.json without conventions falls back to legacy tsv" "1|2" \
  "$(
    c="$(check "$REPO")"
    printf '%s|%s' "${c%%|*}" "$(grep -c ':1: machine-specific path' <<<"$c")"
  )"

new_repo
printf '.env\n' >"$REPO/.gitignore"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/.env"
git -C "$REPO" add .gitignore
git -C "$REPO" add -f .env
expect "a gitignored file force-added is judged" "1|.env:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
expect "--worktree: a tracked gitignored file is judged" 1 "$(rc_of "$REPO" --worktree)"
git -C "$REPO" rm -q --cached .env
expect "--worktree: an untracked gitignored file is not judged" "0|" "$(check "$REPO" --worktree)"

new_repo
mkdir -p "$REPO/notes"
printf 'notes/\n' >"$REPO/.gitignore"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/notes/keys.md"
git -C "$REPO" add .gitignore
git -C "$REPO" add -f notes/keys.md
expect "the Write-time path options do not exempt a commit" 1 \
  "$(
    cd "$REPO" && env CLAUDE_PLUGIN_OPTION_SECRET_PATTERN_DETECTION_ALLOWED_ROOTS="$REPO/notes" \
      CLAUDE_PLUGIN_OPTION_SECRET_PATTERN_DETECTION_SKIP_GITIGNORED=true bash "$CHECK" >/dev/null 2>&1
    printf '%s' "$?"
  )"

new_repo
ln -s "token=$FAKE_GHP" "$REPO/link.txt"
git -C "$REPO" add link.txt
expect "a symbolic link is not judged" "0|" "$(check "$REPO")"

new_repo
s="token=$FAKE_GHP"
{
  printf '\377\376'
  for ((i = 0; i < ${#s}; i++)); do printf '%s\0' "${s:i:1}"; done
  printf '\n\0'
} >"$REPO/export.reg"
git -C "$REPO" add export.reg
expect "a token in a UTF-16LE file blocks" "1|export.reg:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
printf '\211PNG\r\n\032\n\0\0\0\rIHDR\0\0\0\001' >"$REPO/image.png"
git -C "$REPO" add image.png
expect "an ordinary binary with no secret still passes" "0|" "$(check "$REPO")"

new_repo
printf 'line one\nline two\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
expect "--worktree: an uncommitted token blocks" 1 "$(rc_of "$REPO" --worktree)"
git -C "$REPO" checkout -q notes.md
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/loose.md"
expect "--worktree: an untracked file is judged whole" "1|loose.md:1: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO" --worktree)"
rm "$REPO/loose.md"
expect "--worktree: no uncommitted change passes" "0|" "$(check "$REPO" --worktree)"

new_repo
printf 'token=%s\n\0' "$FAKE_GHP" >"$REPO/held.bin"
git -C "$REPO" add held.bin
git -C "$REPO" commit -q -m held --no-verify
git -C "$REPO" mv held.bin moved.bin
expect "--worktree: an exact rename of a file holding a token is still scanned" "1|moved.bin:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO" --worktree)"

new_repo
BS="\\"
FAKE_WIN="C:${BS}Users${BS}alice${BS}build.log"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/a.md"
printf 'see %s here\n' "$FAKE_LINUX" >"$REPO/b.md"
for c in c c2 c3; do
  printf '#!/bin/sh\necho %s >%sdev%snull\n' "$c" "$SL" "$SL" >"$REPO/$c.sh"
done
printf 'log = "%s"\n' "$FAKE_WIN" >"$REPO/d.ps1"
printf 'log = "%s"\nsrc = "%s"\n' "$FAKE_WIN" "$FAKE_LINUX" >"$REPO/e.ps1"
printf '\303\251t\303\251 dev notes\n' >"$REPO/f.md"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/n.bin"
want="1|a.md:1: secret or credential pattern: GitHub PAT
b.md:1: machine-specific path (Linux user path detected)
e.ps1:2: machine-specific path (Linux user path detected)
n.bin:1: secret or credential pattern: GitHub PAT"
if printf 'token=%s\n' "$FAKE_GHP" 2>/dev/null >"$REPO/q\"x.txt"; then
  want="$want
q\"x.txt:1: secret or credential pattern: GitHub PAT"
else
  echo "SKIP: this file system refuses a name holding a double quote"
fi
git -C "$REPO" add -A
expect "files judged together keep each file's findings" "$want
$HINT" "$(check "$REPO")"

new_repo
for line in 1 2 3 4; do printf 'p%s %s\n' "$line" "$FAKE_LINUX"; done >"$REPO/x.md"
printf 'ci %shome%srunner%swork\nsee %s\n' "$SL" "$SL" "$SL" "$FAKE_LINUX" >"$REPO/y.md"
git -C "$REPO" add -A
expect "files judged in one batch each keep their first three path lines and their own exemptions" \
  "1|x.md:1: machine-specific path (Linux user path detected)
x.md:2: machine-specific path (Linux user path detected)
x.md:3: machine-specific path (Linux user path detected)
y.md:2: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

BSD_TR="$WORK/bsd-tr"
mkdir "$BSD_TR"
cat >"$BSD_TR/tr" <<EOF
#!/bin/sh
[ "\${LC_ALL:-}" = C ] && exec $(command -v tr) "\$@"
f=\$(mktemp) || exit 2
cat >"\$f"
if LC_ALL=C grep -aq "\$(printf '\\351')" "\$f"; then rm -f "\$f"; echo 'tr: Illegal byte sequence' >&2; exit 1; fi
$(command -v tr) "\$@" <"\$f"
rc=\$?
rm -f "\$f"
exit \$rc
EOF
chmod +x "$BSD_TR/tr"
new_repo
latin1_name=$'latin1-\351.md'
without_gawk_locale_warning() {
  printf '%s|%s' "${1%%|*}" "$(printf '%s\n' "${1#*|}" | grep -av '^awk:.*warning: Invalid multibyte data')"
}
if printf 'see %s here\n' "$FAKE_LINUX" 2>/dev/null >"$REPO/$latin1_name"; then
  printf 'see %s here\n' "$FAKE_LINUX" >"$REPO/plain.md"
  git -C "$REPO" add -A
  want="1|$latin1_name:1: machine-specific path (Linux user path detected)
plain.md:1: machine-specific path (Linux user path detected)
$HINT"
  expect "a file name that is not valid UTF-8 keeps the batch path findings" "$want" \
    "$(without_gawk_locale_warning "$(check "$REPO")")"
  expect "a file name that is not valid UTF-8 keeps the batch path findings under a tr that stops at an invalid byte" \
    "$want" "$(without_gawk_locale_warning "$(PATH="$BSD_TR:$PATH" check "$REPO")")"
else
  echo "SKIP: this file system refuses a name that is not valid UTF-8"
fi

expect "the batch path scan reports an error, not a clean result, when its file directory is missing" 2 \
  "$(bash -c '. "$1"; hpp::scan_files "" "$2" 0 "$PWD/x.md" >/dev/null 2>&1; echo $?' _ \
    "$HERE/hardcoded-path-patterns.sh" "$WORK/no-such-dir")"

new_repo
git -C "$REPO" checkout -q -b side
printf 'line one\nside change\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/side.txt"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/side.bin"
git -C "$REPO" add notes.md side.txt side.bin
git -C "$REPO" commit -q -m side --no-verify
git -C "$REPO" checkout -q main
printf 'line one\nmain change\n' >"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit side >/dev/null 2>&1
expect "the merge stops on the conflict" yes "$(test -f "$REPO/.git/MERGE_HEAD" && echo yes)"
printf 'line one\nresolved\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a path and secrets the merged branch already holds pass" "0|" "$(check "$REPO")"
FAKE_LINUX_NEW="${SL}home${SL}bob${SL}build${SL}out.log"
printf 'line one\nresolved at %s\nsee %s here\n' "$FAKE_LINUX_NEW" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a path the conflict resolution writes blocks, naming that line" "1|notes.md:2: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"
printf 'line one\nresolved %s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a merge: a secret the conflict resolution writes blocks" "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
printf 'line one\nresolved\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
printf 'token=%s\nmerge adds %s\n' "$FAKE_GHP" "$FAKE_LINUX_NEW" >"$REPO/side.txt"
git -C "$REPO" add notes.md side.txt
expect "a merge: a path the merge adds to a file the merged branch brings blocks" "1|side.txt:2: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

new_repo
for b in one two; do
  git -C "$REPO" checkout -q -b "$b" main
done
git -C "$REPO" checkout -q one
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/one.txt"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/one.bin"
git -C "$REPO" add one.txt one.bin
git -C "$REPO" commit -q -m one --no-verify
git -C "$REPO" checkout -q two
printf 'see %s here\n' "$FAKE_LINUX" >"$REPO/two.txt"
printf 'MZ\0token=%s\n' "$FAKE_OPENAI" >"$REPO/two.bin"
git -C "$REPO" add two.txt two.bin
git -C "$REPO" commit -q -m two --no-verify
git -C "$REPO" checkout -q main
printf 'line one\nmain change\n' >"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit one two >/dev/null 2>&1
expect "an octopus merge stops before committing with two merge heads" 2 "$(wc -l <"$REPO/.git/MERGE_HEAD" | tr -d ' ')"
expect "an octopus merge: secrets and paths each merged branch already holds pass" "0|" "$(check "$REPO")"
printf 'see %s here\nmerge adds %s\n' "$FAKE_LINUX" "$FAKE_LINUX_NEW" >"$REPO/two.txt"
git -C "$REPO" add two.txt
expect "an octopus merge: a path the merge adds to a file the second merged branch brings blocks" "1|two.txt:2: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

new_repo
blob="$(printf 'token=%s' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
tree="$(printf '120000 blob %s\tt.txt\n' "$blob" | git -C "$REPO" mktree)"
side="$(git -C "$REPO" commit-tree -p "$(git -C "$REPO" rev-parse HEAD)" -m side "$tree")"
git -C "$REPO" update-index --add --cacheinfo "100644,$blob,t.txt"
printf '%s\n' "$side" >"$REPO/.git/MERGE_HEAD"
expect "a merge: a symlink target turned into a regular file with the same bytes is judged" "1|t.txt:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
blob="$(printf 'elsewhere' | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --add --cacheinfo "120000,$blob,t.txt"
git -C "$REPO" commit -q -m link --no-verify
blob="$(printf 'clean\ntoken=%s\n' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "100644,$blob,t.txt"
expect "a symlink turned into a regular file is judged whole" "1|t.txt:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

notes="$(git -C "$REPO" rev-parse HEAD:notes.md)"
tree="$(printf '100644 blob %s\tnotes.md\n100644 blob %s\tt.txt\n' "$notes" "$blob" | git -C "$REPO" mktree)"
side="$(git -C "$REPO" commit-tree -p "$(git -C "$REPO" rev-parse HEAD~1)" -m side "$tree")"
blob="$(printf 'clean\ntoken=%s\nmerge adds %s\n' "$FAKE_GHP" "$FAKE_LINUX_NEW" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "100644,$blob,t.txt"
printf '%s\n' "$side" >"$REPO/.git/MERGE_HEAD"
expect "a merge: a symlink turned into a regular file is judged on what the merge adds" "1|t.txt:3: machine-specific path (Linux user path detected)
$HINT" "$(check "$REPO")"

new_repo
printf 'clean\n' >"$REPO/t.txt"
git -C "$REPO" add t.txt
git -C "$REPO" commit -q -m file --no-verify
blob="$(printf 'token=%s' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "120000,$blob,t.txt"
expect "a regular file turned into a symlink is not judged" "0|" "$(check "$REPO")"

NO_GL="$WORK/no-gitleaks"
mkdir "$NO_GL"
for b in git awk grep sed sort cut tr cat cmp wc head uniq mktemp rm mkdir cp mv dirname basename sh; do
  p="$(real_tool::path "$b" 2>/dev/null || true)"
  if [[ -n "$p" ]]; then
    printf '#!%s\nexec %q "$@"\n' "$BASH" "$p" >"$NO_GL/$b"
    chmod +x "$NO_GL/$b"
  fi
done
SHIMS="$WORK/shims"
SHIMS_FB="$WORK/shims-fb"
mkdir "$SHIMS" "$SHIMS_FB"
HAS_GL=0
command -v gitleaks >/dev/null 2>&1 && HAS_GL=1
for t in gitleaks awk grep sed sort cut; do
  if [[ "$t" == gitleaks && "$HAS_GL" -eq 0 ]]; then
    continue
  fi
  printf '#!%s\ncase " $* " in\n*"$SHIM_FAIL"*) echo "%s: cmd. line:2: fatal error: internal error" >&2; [ -z "$SHIM_RC" ] || cat >/dev/null; exit "${SHIM_RC:-2}" ;;\nesac\nexec %q "$@"\n' \
    "$BASH" "$t" "$(command -v "$t")" >"$SHIMS/$t"
  chmod +x "$SHIMS/$t"
  if [[ "$t" != gitleaks ]]; then
    cp "$SHIMS/$t" "$SHIMS_FB/$t"
  fi
done
check_failing() {
  local err rc
  err="$(cd "$1" && PATH="$SHIMS:$PATH" SHIM_FAIL="$2" "$BASH" "$CHECK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "${err##*$'\n'}"
}
check_failing_fb() {
  local err rc
  err="$(cd "$1" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL="$2" "$BASH" "$CHECK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "${err##*$'\n'}"
}
SCAN_ERR='guardrails: the content scan did not finish, so this change was not fully scanned; fix the tool failure named above, then commit again.'
FAKE_MAC_SHARED="${SL}Users${SL}Shared${SL}cache"
FAKE_MAC="${SL}Users${SL}alice${SL}projects${SL}demo"
if ((HAS_GL)); then
  for c in \
    'the gitleaks scan|--staged|token=%s\n' \
    'the reindent line filter|non-reindent-ranges.awk|see '"$FAKE_LINUX"' here %.0s\n' \
    'the findings sort|-k1,1|token=%s\n'; do
    IFS='|' read -r label marker body <<<"$c"
    new_repo
    # shellcheck disable=SC2059 # body is the fixture format
    printf "line one\nline two\n$body" "$FAKE_GHP" >"$REPO/notes.md"
    git -C "$REPO" add notes.md
    expect "a failing scan tool blocks: $label" "1|$SCAN_ERR" "$(check_failing "$REPO" "$marker")"
  done
fi
for c in \
  'the changed-line ranges|/^\+\+\+ /|token=%s\n' \
  'the added-lines filter|left == 1|token=%s\n' \
  'the findings filter|match($0, /:[0-9]+: /)|token=%s\n' \
  'the path findings|found[id]|see '"$FAKE_LINUX"' here %.0s\n' \
  'the per-file path findings|tag=|accent \303\251 %.0s\n' \
  'the macOS Shared re-test|keep=|a '"$FAKE_MAC_SHARED"' b '"$FAKE_MAC"' %.0s\n' \
  'the secret prefilter grep|-hE|token=%s\n' \
  'the secret findings sed|(line|token=%s\n' \
  'the fallback findings sort|-k1,1n|token=%s\n' \
  'the findings cut|-f3-|token=%s\n'; do
  IFS='|' read -r label marker body <<<"$c"
  new_repo
  # shellcheck disable=SC2059 # body is the fixture format
  printf "line one\nline two\n$body" "$FAKE_GHP" >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  expect "a failing fallback scan tool blocks: $label" "1|$SCAN_ERR" "$(check_failing_fb "$REPO" "$marker")"
done
new_repo
printf 'line one\nline two\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
if ((HAS_GL)); then
  err="$(cd "$REPO" && PATH="$SHIMS:$PATH" SHIM_FAIL='--staged' "$BASH" "$CHECK" 2>&1 >/dev/null)"
  expect "a failing scan tool is named even when its stderr is discarded" yes \
    "$(grep -qxF 'guardrails: gitleaks exited 2 during the content scan' <<<"$err" && echo yes)"
fi
err="$(cd "$REPO" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL='-hE' "$BASH" "$CHECK" 2>&1 >/dev/null)"
expect "a failing fallback grep is named even when its stderr is discarded" yes \
  "$(grep -qxF 'guardrails: grep exited 2 during the content scan' <<<"$err" && echo yes)"
new_repo
printf 'line one\na %s b %s\n' "$FAKE_MAC_SHARED" "$FAKE_MAC" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a macOS user path beside /Users/Shared on the same line still blocks" \
  "1|notes.md:2: machine-specific path (macOS user path detected)
$HINT" "$(check "$REPO")"
new_repo
mkdir -p "$REPO/scripts/linux" "$REPO/scripts/macos"
printf 'line one\ncd '\''%s'\''\n' "$FAKE_LINUX" >"$REPO/scripts/linux/setup.sh"
printf 'line one\ncd '\''%s'\''\n' "$FAKE_MAC" >"$REPO/scripts/macos/setup.sh"
printf 'line one\ncd '\''%s'\''\ncd '\''%s'\''\n' "${SL}home${SL}runner" "$FAKE_MAC_SHARED" >"$REPO/notes.md"
git -C "$REPO" add scripts/linux/setup.sh scripts/macos/setup.sh notes.md
expect "root-relative OS script directories and quoted runner/Shared paths pass" "0|" "$(check "$REPO")"
new_repo
printf 'line one\ntoken=%s # gitleaks:allow\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "gitleaks:allow comments do not bypass detection" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
new_repo
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
printf 'notes.md:secret-github-pat:2\n' >"$REPO/.gitleaksignore"
git -C "$REPO" add notes.md .gitleaksignore
expect ".gitleaksignore does not bypass detection" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
new_repo
printf '*.sec diff=hide\n' >"$REPO/.gitattributes"
git -C "$REPO" config diff.hide.textconv true
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/payload.sec"
git -C "$REPO" add .gitattributes payload.sec
expect "a custom textconv diff driver cannot hide a staged token" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
OLD_GIT="$WORK/old-git"
mkdir -p "$OLD_GIT"
printf '#!%s\nif [ "${1:-}" = version ]; then echo "git version 2.39.0"; exit 0; fi\nexec %q "$@"\n' \
  "$BASH" "$(command -v git)" >"$OLD_GIT/git"
chmod +x "$OLD_GIT/git"
err="$(cd "$REPO" && PATH="$OLD_GIT:$PATH" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "git < 2.40 falls back and still blocks a token under a custom textconv driver" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
new_repo
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/n.bin"
git -C "$REPO" add n.bin
expect "a failing scan tool blocks: the NUL-file pass merge" "1|$SCAN_ERR" "$(check_failing "$REPO" 'p2 = 1')"
for c in 'notes.md|token=%s\n' 'n.bin|MZ\0token=%s\n'; do
  IFS='|' read -r f body <<<"$c"
  new_repo
  # shellcheck disable=SC2059 # body is the fixture format
  printf "$body" "$FAKE_GHP" >"$REPO/$f"
  git -C "$REPO" add "$f"
  expect "a secret whose label step prints nothing still blocks: $f" "1|$HINT" "$(SHIM_RC=0 check_failing_fb "$REPO" '-d: -f1')"
  err="$(cd "$REPO" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL='-d: -f1' SHIM_RC=0 "$BASH" "$CHECK" 2>&1 >/dev/null)"
  expect "a secret whose label step prints nothing names its file: $f" yes \
    "$(grep -qxF "$f: secret or credential pattern: a secret pattern (line unknown)" <<<"$err" && echo yes)"
done
new_repo
printf 'line one\nline two\nclean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a scan whose tools all succeed passes through the shims" "0|" "$(check_failing "$REPO" 'no-such-marker')"

new_repo
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks falls back and blocks a planted token (human)" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
err="$(cd "$REPO" && PATH="$NO_GL" CLAUDECODE=1 "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks falls back and blocks a planted token (agent)" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
err="$(cd "$REPO" && PATH="$NO_GL" CLAUDECODE=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing GIT_CONFIG_VALUE_0=gitleaks "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "checks.skipmissing=gitleaks cannot bypass detection when gitleaks is absent" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
printf 'clean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks passes a clean staged file via fallback" "0|" "$rc|$err"
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" --worktree 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks passes --worktree cleanly" "0|" "$rc|$err"

new_repo
printf 'line one of unchanged context\nline two of unchanged context\nline three of unchanged context\nline four of unchanged context\n%s\n' "$FAKE_LINUX" >"$REPO/old.md"
git -C "$REPO" add old.md
git -C "$REPO" commit -q -m "seed path" --no-verify
git -C "$REPO" mv old.md moved.md
printf 'line one of unchanged context\nline two of unchanged context\nline three of unchanged context\nline four of unchanged context\n  %s\n' "$FAKE_LINUX" >"$REPO/moved.md"
git -C "$REPO" add moved.md
expect "a renamed and reindented file carrying an existing machine path passes" "0|" "$(check "$REPO")"

new_repo
printf '%s\nkeep one\nkeep two\nkeep three\n' "$FAKE_LINUX" >"$REPO/cross.md"
git -C "$REPO" add cross.md
git -C "$REPO" commit -q -m "seed cross-hunk" --no-verify
printf 'keep one\nkeep two\nkeep three\n  %s\n' "$FAKE_LINUX" >"$REPO/cross.md"
git -C "$REPO" add cross.md
expect "a machine path moved and reindented across separate -U0 hunks passes" "0|" "$(check "$REPO")"

new_repo
git -C "$REPO" config color.diff always
git -C "$REPO" config diff.noprefix true
git -C "$REPO" config diff.mnemonicPrefix true
git -C "$REPO" config diff.srcPrefix old/
git -C "$REPO" config diff.dstPrefix new/
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/colored.md"
git -C "$REPO" add colored.md
expect "pre-commit blocks a planted token with color.diff=always and custom diff prefixes" \
  "1|colored.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"

new_repo
BS="\\"
FAKE_AWS="AKIA$(printf 'A%.0s' {1..16})"
FAKE_WIN="C:${BS}Users${BS}alice${BS}projects${BS}demo"
FAKE_PEM="-----BEGIN RSA ""PRIVATE KEY-----"
printf 'clean line\ntoken=%s\nkey=%s\naws=%s\npem=%s\nlinux=%s\nmac=%s\nwin=%s\nrunner=%s\nshared=%s\n' \
  "$FAKE_GHP" "$FAKE_OPENAI" "$FAKE_AWS" "$FAKE_PEM" "$FAKE_LINUX" "$FAKE_MAC" "$FAKE_WIN" "${SL}home${SL}runner" "$FAKE_MAC_SHARED" \
  >"$REPO/parity.md"
git -C "$REPO" add parity.md
gl_par="$(check "$REPO")"
fb_par_err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" 2>&1 >/dev/null)"
fb_par_rc=$?
expect "gitleaks and fallback paths report identical findings across secret and machine-path rules" \
  "$fb_par_rc|$fb_par_err" "$gl_par"

OVER='is over 1048576 bytes in its added lines, so the content scan did not read it; check it for secrets and machine-specific paths yourself.'
big_lines() { head -c 1200000 /dev/zero | tr '\0' 'a' | fold -w 99; }
big_file() { {
  printf 'token=%s\n' "$FAKE_GHP"
  big_lines
} >"$1"; }
new_repo
big_file "$REPO/big.log"
git -C "$REPO" add big.log
expect "a staged file that adds more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO")"
expect "--worktree: a file that adds more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO" --worktree)"

new_repo
big_file "$REPO/big.log"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/big.bin"
big_lines >>"$REPO/big.bin"
git -C "$REPO" add big.log big.bin
git -C "$REPO" commit -q -m big --no-verify
printf 'clean addition\n' >>"$REPO/big.log"
git -C "$REPO" add big.log
expect "a clean line added to a file over the cap passes without a notice" "0|" "$(check "$REPO")"
expect "without gitleaks: a clean line added to a file over the cap passes without a notice" "0|" "$(check_without_gitleaks "$REPO")"
last="$(($(wc -l <"$REPO/big.log") + 1))"
printf 'token=%s see %s\n' "$FAKE_GHP" "$FAKE_LINUX" >>"$REPO/big.log"
want="1|big.log:$last: machine-specific path (Linux user path detected)
big.log:$last: secret or credential pattern: GitHub PAT
$HINT"
expect "--worktree: a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check "$REPO" --worktree)"
git -C "$REPO" add big.log
expect "a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check "$REPO")"
expect "without gitleaks: a token and a home path added to a file over the cap block, naming only that line" "$want" "$(check_without_gitleaks "$REPO")"
git -C "$REPO" reset -q --hard
printf 'x' >>"$REPO/big.bin"
git -C "$REPO" add big.bin
want="0|guardrails: big.bin is over 1048576 bytes and not text, so the content scan did not read it; check it for secrets and machine-specific paths yourself."
expect "a changed binary file over the cap passes unread and says so" "$want" "$(check "$REPO")"
expect "without gitleaks: a changed binary file over the cap passes unread and says so" "$want" "$(check_without_gitleaks "$REPO")"
expect "--worktree: a changed binary file over the cap passes unread and says so" "$want" "$(check "$REPO" --worktree)"

new_repo
big_lines >"$REPO/a\"b.log"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m big --no-verify
printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/a\"b.log"
git -C "$REPO" add -A
want="0|guardrails: a\"b.log is over 1048576 bytes and has a quote, a backslash or a control character in its name, so the content scan did not read it; check it for secrets and machine-specific paths yourself."
expect "without gitleaks: a file over the cap with a quote in its name passes unread and says so" "$want" "$(check_without_gitleaks "$REPO")"
expect "--worktree: a file over the cap with a quote in its name passes unread and says so" "$want" "$(check "$REPO" --worktree)"

new_repo
big_lines >"$REPO/big.log"
git -C "$REPO" add big.log
git -C "$REPO" commit -q -m big --no-verify
git -C "$REPO" switch -q -c side
printf 'side %s\n' "$FAKE_LINUX" >>"$REPO/big.log"
git -C "$REPO" commit -q -am side --no-verify
git -C "$REPO" switch -q main
printf 'main\n' >>"$REPO/notes.md"
git -C "$REPO" commit -q -am main --no-verify
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/big.log"
git -C "$REPO" add big.log
want="1|big.log:$(wc -l <"$REPO/big.log" | tr -d ' '): secret or credential pattern: GitHub PAT
$HINT"
expect "a merge that adds a token to a file over the cap blocks, naming only that line" "$want" "$(check "$REPO")"
expect "without gitleaks: a merge that adds a token to a file over the cap blocks, naming only that line" "$want" "$(check_without_gitleaks "$REPO")"

new_repo
big_lines >"$REPO/big.log"
git -C "$REPO" add big.log
git -C "$REPO" commit -q -m big --no-verify
{
  printf 'token=%s\n' "$FAKE_GHP"
  big_lines | tr a b
} >"$REPO/big.log"
git -C "$REPO" add big.log
expect "a file over the cap that is rewritten by more than the cap passes unread and says so" "0|guardrails: big.log $OVER" "$(check "$REPO")"

HELD_FILE='[a file whose name contains a secret; rename it]'
HELD_FOLDER='[a folder whose name contains a secret; rename it]'
name_finding() { printf '%s: secret or credential pattern in the path: %s' "$1" "${2:-GitHub PAT}"; }
new_repo
mkdir "$REPO/docs"
printf 'clean\n' >"$REPO/docs/x-$FAKE_GHP.md"
expect "--worktree: a token in an untracked file's name blocks" "1|$(name_finding "docs/$HELD_FILE")
$HINT" "$(check "$REPO" --worktree)"
mkdir "$REPO/docs/$FAKE_GHP"
printf 'clean\n' >"$REPO/docs/$FAKE_GHP/notes.md"
git -C "$REPO" add "docs/$FAKE_GHP"
expect "a token in a folder name blocks without printing the token" "1|$(name_finding "docs/$HELD_FOLDER/notes.md")
$HINT" "$(check "$REPO")"
git -C "$REPO" rm -rqf "docs/$FAKE_GHP"
git -C "$REPO" add docs
want="1|$(name_finding "docs/$HELD_FILE")
$HINT"
expect "a token only in a new file's name blocks without printing the token" "$want" "$(check "$REPO")"
expect "without gitleaks: a token only in a new file's name blocks" "$want" "$(check_without_gitleaks "$REPO")"
git -C "$REPO" commit -q -m named --no-verify
printf 'more\n' >>"$REPO/docs/x-$FAKE_GHP.md"
git -C "$REPO" add docs
expect "a change to a file whose committed name holds a token passes" "0|" "$(check "$REPO")"
git -C "$REPO" mv "docs/x-$FAKE_GHP.md" docs/x.md
expect "renaming the file to a clean name clears the finding" "0|" "$(check "$REPO")"
git -C "$REPO" commit -q -m renamed --no-verify
git -C "$REPO" mv docs/x.md "docs/y-$FAKE_GHP.md"
expect "a rename to a name that holds a token blocks" "1|$(name_finding "docs/$HELD_FILE")
$HINT" "$(check "$REPO")"

new_repo
{
  printf 'see %s\n' "$FAKE_LINUX"
  big_lines
} >"$REPO/over-$FAKE_GHP.log"
mkdir "$REPO/in-$FAKE_GHP"
printf 'see %s\n' "$FAKE_LINUX" | tee "$REPO/x-$FAKE_GHP.md" >"$REPO/in-$FAKE_GHP/a.md"
git -C "$REPO" add -A
got="$(check "$REPO")"
expect "a content finding in a file whose name holds a token withholds the name" yes \
  "$(grep -qxF "$HELD_FILE:1: machine-specific path (Linux user path detected)" <<<"$got" && echo yes)"
expect "a content finding under a folder whose name holds a token withholds the folder" yes \
  "$(grep -qF "$HELD_FOLDER/a.md:1: machine-specific path (Linux user path detected)" <<<"$got" && echo yes)"
expect "the notice for an unread file whose name holds a token withholds the name" yes \
  "$(grep -qF "guardrails: $HELD_FILE $OVER" <<<"$got" && echo yes)"
expect "no line of a report prints a token from a file name" "" "$(grep -F "$FAKE_GHP" <<<"$got")"

digits=123456789012
jwt="$(printf '{"alg":"RS256","typ":"JWT"}' | base64 | tr -d '=\n')"
for c in \
  "Slack Bot Token|xoxb-$digits-$digits-Fake" \
  "Slack User/App Token|xoxp-$digits-$digits-$digits-Fake" \
  "GitHub App Token|ghs_$jwt.eyJpc3MiOiJmYWtlIn0.Fake" \
  "GitLab PAT|glpat-$(printf 'A%.0s' {1..20})Fake.01.fake" \
  "Stripe Key|sk_live_$(printf 'A%.0s' {1..99})Fake"; do
  new_repo
  mkdir "$REPO/logs"
  printf 'clean\n' >"$REPO/logs/x-${c#*|}.txt"
  git -C "$REPO" add logs
  expect "no part of a token in a file name is printed: ${c%%|*}" "1|$(name_finding "logs/$HELD_FILE" "${c%%|*}")
$HINT" "$(check "$REPO")"
done

mkdir "$WORK/trace"
printf '#!/bin/sh\nprintf "grep\\n" >>"$GREP_LOG"\nexec %q "$@"\n' "$(command -v grep)" >"$WORK/trace/grep"
chmod +x "$WORK/trace/grep"
greps=()
for w in 2 20; do
  new_repo
  for ((i = 1; i <= w; i++)); do printf 'clean\n' >"$REPO/$i-$FAKE_GHP.md"; done
  git -C "$REPO" add -A
  : >"$WORK/greps"
  got="$(GREP_LOG="$WORK/greps" PATH="$WORK/trace:$PATH" check "$REPO")"
  expect "each of $w files whose names hold a token is reported" "$w" "$(grep -cxF "$(name_finding "$HELD_FILE")" <<<"${got#1|}")"
  greps+=("$(wc -l <"$WORK/greps" | tr -d ' ')")
done
expect "the scan of file names starts as many greps for 20 secret names as for 2" "${greps[0]}" "${greps[1]}"

new_repo
ln -s notes.md "$REPO/link-$FAKE_GHP"
git -C "$REPO" add -A
expect "a token in a symbolic link's name blocks" "1|$(name_finding "$HELD_FILE")
$HINT" "$(check "$REPO")"

new_repo
git -C "$REPO" switch -q -c side
printf 'clean\n' >"$REPO/x-$FAKE_GHP.md"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m side --no-verify
git -C "$REPO" switch -q main
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
expect "a merge: a file name the merged branch already holds passes" "0|" "$(check "$REPO")"
printf 'clean\n' >"$REPO/z-$FAKE_GHP.md"
git -C "$REPO" add -A
expect "a merge: a file name the merge adds blocks" "1|$(name_finding "$HELD_FILE")
$HINT" "$(check "$REPO")"

new_repo
exempt_files=(.claude/hooks/a.sh .env.example node_modules/b.js tests/fixtures/c.txt)
want="1|"
for f in "${exempt_files[@]}"; do
  mkdir -p "$(dirname "$REPO/$f")"
  printf 'token=%s\n' "$FAKE_GHP" >"$REPO/$f"
  want+="$f:1: secret or credential pattern: GitHub PAT"$'\n'
done
want+="$HINT"
printf 'clean\n' >"$REPO/tests/fixtures/x-$FAKE_GHP.txt"
git -C "$REPO" add -Af
expect "the built-in exemptions cover file contents and names" "0|" "$(check "$REPO")"
expect "without gitleaks: the built-in exemptions cover file contents and names" "0|" "$(check_without_gitleaks "$REPO")"
expect "GUARDRAILS_BUILTIN_EXEMPTIONS=on keeps the built-in exemptions" "0|" "$(GUARDRAILS_BUILTIN_EXEMPTIONS=on check "$REPO")"
git -C "$REPO" rm -q --cached "tests/fixtures/x-$FAKE_GHP.txt"
expect "GUARDRAILS_BUILTIN_EXEMPTIONS=off scans the exempt files" "$want" "$(GUARDRAILS_BUILTIN_EXEMPTIONS=off check "$REPO")"
expect "without gitleaks: GUARDRAILS_BUILTIN_EXEMPTIONS=off scans the exempt files" "$want" "$(GUARDRAILS_BUILTIN_EXEMPTIONS=off check_without_gitleaks "$REPO")"
expect "an unknown GUARDRAILS_BUILTIN_EXEMPTIONS value scans the exempt files" "$want" "$(GUARDRAILS_BUILTIN_EXEMPTIONS=OFF check "$REPO")"
expect "an empty GUARDRAILS_BUILTIN_EXEMPTIONS value scans the exempt files" "$want" "$(GUARDRAILS_BUILTIN_EXEMPTIONS='' check "$REPO")"

COPY="$WORK/plugin"
mkdir -p "$COPY"/{git-hooks,hooks,lib/git-hooks/shared,lib/secret-detection,lib/path-detection}
cp "$HERE"/{pre-commit-content,pre-push-content,push-destination,content-scan,gitleaks-scan}.sh "$HERE"/{commit-ranges,non-reindent-ranges}.awk "$HERE/gitleaks-content.toml" "$COPY/git-hooks"
cp "$HERE"/hook-{json,stdin,git,path}.sh "$COPY/hooks"
cp "$HERE/secret-patterns.sh" "$COPY/lib/secret-detection"
cp "$HERE/hardcoded-path-patterns.sh" "$PLUGIN/../path-detection/machine-path-patterns.sh" "$COPY/lib/path-detection"
cp "$PLUGIN"/lib/{check-lib,missing-tool}.sh "$COPY/lib/git-hooks/shared"
cat >"$COPY/lib/git-hooks/check-lib.sh" <<'EOF'
lib="${lib%/*}/shared/check-lib.sh"
. "$lib" || exit 1
printf 'wrapper of %s\n' "${0##*/}" >&2
EOF
new_repo
printf 'token=%s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
want="1|wrapper of pre-commit-content.sh
notes.md:1: secret or credential pattern: GitHub PAT
notes.md:2: machine-specific path (Linux user path detected)
$HINT"
expect "the plugin folder layout: each file finds its siblings, and check-lib.sh can be a wrapper" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
expect "the plugin folder layout without gitleaks finds the same" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check_without_gitleaks "$REPO")"
expect "the plugin folder layout: the pre-push scan loads through the wrapper" "0|wrapper of pre-push-content.sh" \
  "$(CHECK="$COPY/git-hooks/pre-push-content.sh" check "$REPO" </dev/null)"
for program in commit-ranges.awk non-reindent-ranges.awk; do
  mv "$COPY/git-hooks/$program" "$WORK/$program"
  got="$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
  expect "without $program the scan stops and names the fix" "1|yes" \
    "${got%%|*}|$(grep -q "$program is missing in $COPY/git-hooks, .*Fix: copy it there" <<<"$got" && echo yes)"
  cp "$HERE/$program" "$COPY/git-hooks"
  expect "copying $program there clears that" "$want" "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
done

# shellcheck source=hook-json.sh
source "$HERE/hook-json.sh"
content_fields() {
  local rc=0 body
  hook::_fast_fields "$1" .tool_name .tool_input.content || rc=$?
  hook::jq_fields "$1" .tool_name .tool_input.content || return
  body="${HOOK_JQ_FIELDS[1]//$'\n'/}"
  printf '%s|%s|%s' "$rc" "${HOOK_JQ_FIELDS[0]}" "${#body}"
}
write_event() { printf '{"tool_name":"Write","tool_input":{"content":"%s"}}' "$1"; }
printf -v LONG_TEXT '%*s' 5000 ''
printf -v ESCAPES '\\n%.0s' {1..33}
expect "hook-json: a short event is read without jq" "0|Write|1" "$(content_fields "$(write_event "${ESCAPES:2}x")")"
expect "hook-json: an event over 4096 characters is left to jq" "2|Write|5000" "$(content_fields "$(write_event "$LONG_TEXT")")"
expect "hook-json: a value with more than 32 escapes is left to jq" "2|Write|1" "$(content_fields "$(write_event "${ESCAPES}x")")"

echo "pre-commit-content: $PASS passed, $FAIL failed"
((FAIL == 0))
