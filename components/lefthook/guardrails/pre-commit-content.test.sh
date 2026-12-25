#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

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
printf 'line one\nline two\n"cwd": "%s"\nsee %s here\nWORKDIR %s\ncd '\''%s'\''\nsee %s and %s\n' \
  "${SL}home${SL}runner" "${SL}home${SL}runner${SL}work${SL}demo${SL}demo" \
  "${SL}home${SL}node${SL}app" "${SL}home${SL}node" \
  "${SL}home${SL}vscode" "${SL}home${SL}vscode${SL}work" >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "hosted runner and fixed container user homes on added lines pass" "0|" "$(check "$REPO")"
expect "without gitleaks: hosted runner and fixed container user homes pass" "0|" "$(check_without_gitleaks "$REPO")"

new_repo
printf 'see %s\nsee %s\nsee %s and %s\n' \
  "${SL}home${SL}nodejs${SL}app" "${SL}home${SL}node-x" \
  "${SL}home${SL}node${SL}app" "$FAKE_LINUX" >"$REPO/similar-node.md"
printf 'see %s\nsee %s\nsee %s and %s\n' \
  "${SL}home${SL}vscode2${SL}app" "${SL}home${SL}vscode-server" \
  "${SL}home${SL}vscode${SL}work" "$FAKE_LINUX" >"$REPO/similar-vscode.md"
git -C "$REPO" add similar-node.md similar-vscode.md
want_similar="1|similar-node.md:1: machine-specific path (Linux user path detected)
similar-node.md:2: machine-specific path (Linux user path detected)
similar-node.md:3: machine-specific path (Linux user path detected)
similar-vscode.md:1: machine-specific path (Linux user path detected)
similar-vscode.md:2: machine-specific path (Linux user path detected)
similar-vscode.md:3: machine-specific path (Linux user path detected)
$HINT"
expect "similar non-exempt container user names and container+user lines still block" "$want_similar" "$(check "$REPO")"
expect "without gitleaks: similar non-exempt container user names and container+user lines still block" "$want_similar" "$(check_without_gitleaks "$REPO")"

expect "hpp::scan_text allows fixed container homes and still blocks non-exempt names without leaking defused text" \
  "0|0|1|no" "$(bash -c '
    . "$1"
    s="${2}home${2}node${2}app and ${2}home${2}vscode${2}work and ${2}home${2}runner"
    hpp::scan_text "$s" "" "" >/dev/null 2>&1; rc1=$?
    hpp::scan_text "WORKDIR ${2}home${2}node${2}app" "" "Dockerfile" >/dev/null 2>&1; rc2=$?
    out=$(hpp::scan_text "see ${2}home${2}node${2}app and $3" "" "" 2>&1); rc3=$?
    leaked=no; [[ "$out" == *"home-node"* ]] && leaked=yes
    printf "%s|%s|%s|%s" "$rc1" "$rc2" "$rc3" "$leaked"
  ' _ "$HERE/hardcoded-path-patterns.sh" "$SL" "$FAKE_LINUX")"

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

path_findings() {
  local got
  got="$(check "$REPO")"
  printf '%s|%s' "${got%%|*}" "$(grep -c ':1: machine-specific path' <<<"$got")"
}
publish_as_origin_main() {
  git -C "$REPO" update-ref refs/remotes/origin/main HEAD
  git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
}
new_repo
mkdir -p "$REPO/docs/conventions" "$REPO/vendor/copies"
printf '# path<TAB>reason\nvendor/copies/\tvendored copies\nlisted.md\tfixture\n' \
  >"$REPO/docs/conventions/guardrails-content-exempt.tsv"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/vendor/copies/tool.sh"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/listed.md"
printf 'see %s\n' "$FAKE_LINUX" >"$REPO/unlisted.md"
git -C "$REPO" add docs vendor listed.md unlisted.md
expect "a list not yet on the default branch exempts nothing: all three files flagged" "1|3" \
  "$(path_findings)"
git -C "$REPO" commit -q -m list --no-verify -- docs
publish_as_origin_main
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
  "$(path_findings)"
git -C "$REPO" commit -q -m auto-exempt --no-verify -- automation.json docs
publish_as_origin_main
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
on_default_branch '{"schemaVersion":1}'
expect "automation.json without conventions falls back to legacy tsv" "1|2" \
  "$(path_findings)"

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
blob="$(printf 'elsewhere' | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --add --cacheinfo "120000,$blob,t.txt"
git -C "$REPO" commit -q -m link --no-verify
printf 'clean\ntext\n' >"$REPO/t.txt"
expect "--worktree: a symlink turned into a clean regular file passes" "0|" "$(check "$REPO" --worktree)"
printf 'clean\ntoken=%s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/t.txt"
expect "--worktree: a symlink turned into a regular file is judged whole" "1|t.txt:2: secret or credential pattern: GitHub PAT
t.txt:3: machine-specific path (Linux user path detected)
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
printf 'clean\n' >"$REPO/t.txt"
git -C "$REPO" add t.txt
git -C "$REPO" commit -q -m file --no-verify
blob="$(printf 'token=%s' "$FAKE_GHP" | git -C "$REPO" hash-object -w --stdin)"
git -C "$REPO" update-index --cacheinfo "120000,$blob,t.txt"
expect "a regular file turned into a symlink is not judged" "0|" "$(check "$REPO")"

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
printf 'clean line\ntoken=%s\nkey=%s\naws=%s\npem=%s\nlinux=%s\nmac=%s\nwin=%s\nrunner=%s\nnode=%s\nvscode=%s\nshared=%s\n' \
  "$FAKE_GHP" "$FAKE_OPENAI" "$FAKE_AWS" "$FAKE_PEM" "$FAKE_LINUX" "$FAKE_MAC" "$FAKE_WIN" \
  "${SL}home${SL}runner" "${SL}home${SL}node${SL}app" "${SL}home${SL}vscode" "$FAKE_MAC_SHARED" \
  >"$REPO/parity.md"
git -C "$REPO" add parity.md
gl_par="$(check "$REPO")"
expect "gitleaks and fallback paths report identical findings across secret and machine-path rules" \
  "$(check_without_gitleaks "$REPO")" "$gl_par"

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
