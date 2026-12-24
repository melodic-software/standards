#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT
unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT "${!GIT_CONFIG_KEY_@}" "${!GIT_CONFIG_VALUE_@}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/pre-push-content.sh"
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
FAKE_LINUX="${SL}home${SL}alice${SL}projects${SL}demo${SL}src${SL}main.sh"
BRANCH="dossier/GH-7579-pre-push-secrets"
ZERO=0000000000000000000000000000000000000000
HINT='guardrails: remove the secrets or machine-specific paths above from the commits that add them (use a placeholder, an environment variable or a portable path, and rewrite each named commit: a later commit that deletes the text still publishes it), then push again. Not a fix: an allow marker, moving a secret to an exempt folder, or skipping the hook.'

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q --bare -b main "$WORK/r$n.git"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name t
  git -C "$REPO" config user.email t@example.invalid
  printf 'line one\nline two\n' >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  git -C "$REPO" commit -q -m seed --no-verify
  git -C "$REPO" remote add origin "$WORK/r$n.git"
  git -C "$REPO" push -q --no-verify origin main 2>/dev/null
  git -C "$REPO" remote set-head origin main >/dev/null
  git -C "$REPO" switch -q -c "$BRANCH"
}

commit_text() {
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%s' "$2" >"$REPO/$1"
  git -C "$REPO" add -- "$1"
  git -C "$REPO" commit -q -m "$3" --no-verify
}

short() { git -C "$REPO" rev-parse --short=12 "$1"; }

push_check() {
  local err rc
  err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\n' "$BRANCH" "$1" "$BRANCH" "$2" |
    bash "$CHECK" origin "$WORK/r$n.git" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

new_push() { push_check "$(git -C "$REPO" rev-parse HEAD)" "$ZERO"; }

mkdir "$WORK/trace"
cat >"$WORK/trace/sort" <<'EOF'
#!/bin/sh
case " $* " in
  *" -k1,1n "* | *" -k1,1 "*) printf 'sort\n' >>"$SORT_LOG" ;;
esac
exec "$REAL_SORT" "$@"
EOF
chmod +x "$WORK/trace/sort"
trace_push() {
  : >"$WORK/sorts"
  REAL_SORT="$(command -v sort)" SORT_LOG="$WORK/sorts" PATH="$WORK/trace:$PATH" new_push
}

new_repo
commit_text notes.md $'line one\nline two\nclean addition\n' "clean"
expect "a new branch whose commits add nothing to find passes" "0|" "$(trace_push)"
expect "a clean push starts no findings sorts" "" "$(<"$WORK/sorts")"

new_repo
big_lines() { head -c 1200000 /dev/zero | tr '\0' 'a' | fold -w 99; }
{
  printf 'token=%s\n' "$FAKE_GHP"
  big_lines
} >"$REPO/big.log"
git -C "$REPO" add big.log
git -C "$REPO" commit -q -m big --no-verify
expect "a pushed file that adds more than the cap passes unread and says so, naming the commit" \
  "0|guardrails: big.log (commit $(short HEAD)) is over 1048576 bytes in its added lines, so the content scan did not read it; check it for secrets and machine-specific paths yourself." "$(new_push)"
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
last="$(($(wc -l <"$REPO/big.log") + 1))"
printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/big.log"
git -C "$REPO" commit -q -am "big token" --no-verify
expect "a token a pushed commit adds to a file over the cap blocks, naming only that line" \
  "1|big.log:$last: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(new_push)"

HELD_FILE='[a file whose name contains a secret; rename it]'
name_finding() { printf '%s: secret or credential pattern in the path: GitHub PAT (commit %s)' "$1" "$2"; }
new_repo
commit_text clean.md $'clean\n' "clean"
commit_text "a/x-$FAKE_GHP.md" $'clean\n' "secret name"
first="$(short HEAD)"
git -C "$REPO" mv "a/x-$FAKE_GHP.md" x.md
git -C "$REPO" commit -q -m "clean name" --no-verify
commit_text "b/x-$FAKE_GHP.md" $'clean\n' "second secret name"
expect "tokens in file names block though a later commit renames one, each naming its own commit" \
  "1|$(name_finding "a/$HELD_FILE" "$first")
$(name_finding "b/$HELD_FILE" "$(short HEAD)")
$HINT" "$(new_push)"

new_repo
{
  printf 'clean\n'
  big_lines
} >"$REPO/x-$FAKE_GHP.log"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m "big secret name" --no-verify
expect "the notice for an unread pushed file whose name holds a token withholds the name, naming the commit" yes \
  "$([[ "$(new_push)" == "1|guardrails: $HELD_FILE (commit $(short HEAD)) is over "* ]] && echo yes)"

new_repo
git -C "$REPO" switch -q -c side
commit_text side.md $'side\n' "side"
git -C "$REPO" switch -q "$BRANCH"
commit_text branch.md $'clean\n' "branch"
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
printf 'clean\n' >"$REPO/x-$FAKE_GHP.md"
git -C "$REPO" add -A
git -C "$REPO" commit -q --no-edit --no-verify
expect "a token in a file name a merge itself adds blocks" \
  "1|$(name_finding "$HELD_FILE" "$(short HEAD)")
$HINT" "$(new_push)"

new_repo
git -C "$REPO" remote add fork "$WORK/fork$n.git"
git init -q --bare "$WORK/fork$n.git"
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
blocked="1|notes.md:3: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT"
push_to() {
  local err rc
  err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\n' "$BRANCH" "$(git rev-parse HEAD)" "$BRANCH" "$ZERO" |
    bash "$CHECK" "$1" "${2:-$(git remote get-url --push "$1" 2>/dev/null || printf '%s' "$1")}" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}
expect "a push to the URL of a configured remote is scanned" "$blocked" "$(push_to "$WORK/r$n.git")"
maybe_there() { printf 'guardrails: %s, so a commit named below may already be there. Fix for such a commit: %s, then push again. Not a fix: skipping the hook.' "$1" "$2"; }
fetch_first() { maybe_there 'this clone lacks some commits of the push destination' "git fetch $1 '+refs/heads/*:refs/destination/heads/*' '+refs/tags/*:refs/destination/tags/*'"; }
follow_fix() { git -C "$REPO" fetch -q "$1" '+refs/heads/*:refs/destination/heads/*' '+refs/tags/*:refs/destination/tags/*'; }
unreachable="1|$(maybe_there 'git ls-remote could not read the push destination' 'make git ls-remote work with the URL that you push to')
${blocked#1|}"
git -C "$REPO" update-ref "refs/remotes/origin/$BRANCH" HEAD
expect "a push to an unreachable URL that no remote has is scanned, though origin holds the commit" "$unreachable" "$(push_to "$WORK/elsewhere.git")"
expect "a push to a remote this clone never fetched is scanned, though origin holds the commit" "$blocked" "$(push_to fork)"
expect "a push to the URL of a remote this clone never fetched is scanned, though origin holds the commit" "$blocked" "$(push_to "$WORK/fork$n.git")"
git init -q --bare "$WORK/mirror$n.git"
git -C "$REPO" push -q --no-verify "$WORK/mirror$n.git" "HEAD:refs/heads/old" 2>/dev/null
expect "a commit that the URL of no remote already holds is not judged again" "0|" "$(push_to "$WORK/mirror$n.git")"
git clone -q -b old "$WORK/mirror$n.git" "$WORK/ahead$n"
git -C "$WORK/ahead$n" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m ahead
git -C "$WORK/ahead$n" push -q --no-verify "$WORK/fork$n.git" HEAD:refs/heads/main 2>/dev/null
expect "a push to a remote that is ahead of this clone names the fetch that leaves out what it holds" \
  "1|$(fetch_first fork)
${blocked#1|}" "$(push_to fork)"
git clone -q "$REPO" "$WORK/second$n"
follow_fix fork
expect "after that fetch the commit is not judged again" "0|" "$(push_to fork)"
git -C "$WORK/fork$n.git" branch -q -m main side
git -C "$WORK/fork$n.git" fetch -q "$REPO" main:main
REPO="$WORK/second$n"
expect "a push to the URL of no remote names a fetch of every branch" \
  "1|$(fetch_first '<the URL that you push to>')
${blocked#1|}" "$(push_to "$WORK/fork$n.git")"
follow_fix "$WORK/fork$n.git"
expect "after that fetch a commit that a side branch there holds is not judged again" "0|" "$(push_to "$WORK/fork$n.git")"
REPO="$WORK/r$n"
git -C "$REPO" for-each-ref --format='delete %(refname)' refs/remotes/fork | git -C "$REPO" update-ref --stdin --no-deref
git init -q --bare "$WORK/empty$n.git"
git -C "$REPO" remote set-url fork "$WORK/empty$n.git"
git -C "$REPO" update-ref refs/remotes/fork/main main
git -C "$REPO" symbolic-ref refs/remotes/fork/HEAD refs/remotes/fork/main
expect "a push to a second remote's URL is scanned against that remote, not origin" "$blocked" "$(push_to "$WORK/empty$n.git")"
expect "a push to origin's URL does not judge a commit origin holds again" "0|" "$(push_to "$WORK/r$n.git")"
for push_option in --push ''; do
  git -C "$REPO" remote set-url --add ${push_option:+"$push_option"} origin "$WORK/empty$n.git"
  expect "a second URL that origin pushes to but does not fetch from is scanned (set-url --add $push_option)" "$blocked" "$(push_to origin "$WORK/empty$n.git")"
  git -C "$REPO" config --unset-all remote.origin.pushurl
done
git -C "$REPO" config --replace-all remote.origin.url "$WORK/r$n.git"
git -C "$REPO" update-ref -d "refs/remotes/origin/$BRANCH"
mkdir "$WORK/hooks$n"
printf '#!/bin/sh\nexec bash "%s" "$@"\n' "$CHECK" >"$WORK/hooks$n/pre-push"
chmod +x "$WORK/hooks$n/pre-push"
pushed="$(git -C "$REPO" -c core.hooksPath="$WORK/hooks$n" push -q "file://$WORK/r$n.git" "$BRANCH" 2>&1)"
expect "git push to a URL runs the scan and is refused" "1|${blocked#1|}" "$?|$(grep -v '^error: failed to push' <<<"$pushed")"
git -C "$REPO" remote rename fork upstream
git -C "$REPO" symbolic-ref -d refs/remotes/origin/HEAD
git -C "$REPO" remote set-url origin "$WORK/none.git"
expect "a push to a URL no remote has is scanned when origin has no known default branch" "$unreachable" "$(push_to "$WORK/elsewhere.git")"
git -C "$REPO" remote remove origin
expect "a push to a URL no remote has is scanned when the only remote is not named origin" "$unreachable" "$(push_to "$WORK/elsewhere.git")"

new_repo
seed="$(git -C "$REPO" rev-parse HEAD)"
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
for remote_sha in "$seed" "$ZERO"; do
  expect "a CRLF on the hook input changes nothing: ${remote_sha:0:4}" \
    "1|notes.md:3: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$remote_sha"$'\r')"
done
expect "a deletion with a CRLF checks nothing" "0|" "$(push_check "$ZERO" "$seed"$'\r')"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
planted="$(short HEAD)"
expect "a pushed commit that adds a token blocks, naming the line and the commit" \
  "1|notes.md:3: secret or credential pattern: GitHub PAT (commit $planted)
$HINT" "$(trace_push)"
expect "findings still go through the sorter" yes "$(test -s "$WORK/sorts" && echo yes)"

new_repo
commit_text notes.md $'line one\nline two\nsee '"$FAKE_LINUX"$' here\n' "path"
expect "a pushed commit that adds a home path blocks" \
  "1|notes.md:3: machine-specific path (Linux user path detected) (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"' see '"$FAKE_LINUX"$'\n' "both"
expect "a pushed line holding a token and a home path reports both findings" \
  "1|notes.md:3: machine-specific path (Linux user path detected) (commit $(short HEAD))
notes.md:3: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
planted="$(short HEAD)"
commit_text notes.md $'line one\nline two\n' "unplant"
expect "a token one commit adds and a later commit removes still blocks" \
  "1|notes.md:3: secret or credential pattern: GitHub PAT (commit $planted)
$HINT" "$(new_push)"

new_repo
commit_text notes.md $'line one\nline two\nsee '"$FAKE_LINUX"$' here\n' "path"
pathed="$(short HEAD)"
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "swap"
swapped="$(short HEAD)"
commit_text notes.md $'line one\nline two\n' "clean up"
expect "each commit of one push blocks on the line it adds, in push order, naming that commit" \
  "1|notes.md:3: machine-specific path (Linux user path detected) (commit $pathed)
notes.md:3: secret or credential pattern: GitHub PAT (commit $swapped)
$HINT" "$(new_push)"

new_repo
commit_text 'dir\new.md' $'see '"$FAKE_LINUX"$' here\n' "backslash"
out="$(new_push)"
expect "a home path in a file whose name holds a backslash blocks, naming the whole file and its commit" yes \
  "$([[ "$out" == "1|"*'dir\new.md:1: machine-specific path (Linux user path detected) (commit '"$(short HEAD))"* ]] && echo yes || echo "$out")"

new_repo
commit_text $'odd\nname.md' $'token='"$FAKE_GHP"$'\n' "newline"
out="$(new_push)"
expect "a token in a file whose name holds a newline still blocks the push" 1 "${out%%|*}"

new_repo
commit_text run.sh $'if x; then\nsee '"$FAKE_LINUX"$' here\ntoken='"$FAKE_GHP"$'\nfi\n' "old"
git -C "$REPO" update-ref refs/remotes/origin/main HEAD
commit_text run.sh $'if x; then\n  see '"$FAKE_LINUX"$' here\n  token='"$FAKE_GHP"$'\nfi\n' "reindent"
expect "a reindent passes the path it moves and blocks the token it moves" \
  "1|run.sh:3: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
commit_text tests/fixtures/token.txt "token=$FAKE_GHP"$'\n' "fixture"
expect "a token under tests/fixtures/ passes, as secret-pattern-detection exempts it" "0|" "$(new_push)"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
old="$(git -C "$REPO" rev-parse HEAD)"
commit_text other.md $'clean\n' "clean"
expect "an update judges only the commits after the remote's tip" "0|" \
  "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$old")"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
git -C "$REPO" push -q --no-verify origin "$BRANCH:other" 2>/dev/null
commit_text other.md $'clean\n' "clean"
expect "a commit a remote-tracking ref holds is not judged again" "0|" "$(new_push)"

expect "a deletion checks nothing" "0|" "$(push_check "$ZERO" "$(git -C "$REPO" rev-parse HEAD)")"

new_repo
git -C "$REPO" switch -q main
commit_text main.md "see $FAKE_LINUX"$'\n' "main path"
git -C "$REPO" push -q --no-verify origin main 2>/dev/null
git -C "$REPO" switch -q "$BRANCH"
commit_text branch.md $'clean\n' "branch"
git -C "$REPO" merge -q --no-edit --no-verify origin/main >/dev/null 2>&1
expect "a merge's lines from the remote's main are not judged again" "0|" "$(new_push)"

new_repo
git -C "$REPO" switch -q main
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/n.bin"
git -C "$REPO" add n.bin
git -C "$REPO" commit -q -m "main binary" --no-verify
git -C "$REPO" push -q --no-verify origin main 2>/dev/null
git -C "$REPO" switch -q "$BRANCH"
commit_text branch.md $'clean\n' "branch"
git -C "$REPO" merge -q --no-edit --no-verify origin/main >/dev/null 2>&1
expect "a merge's binary file from the remote's main is not judged again" "0|" "$(new_push)"

new_repo
git -C "$REPO" switch -q -c side
commit_text side.md $'side\n' "side"
git -C "$REPO" switch -q "$BRANCH"
commit_text branch.md $'clean\n' "branch"
git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
printf 'resolved\ntoken=%s\n' "$FAKE_GHP" >"$REPO/side.md"
git -C "$REPO" add side.md
git -C "$REPO" commit -q --no-edit --no-verify
expect "a token a merge's own resolution adds blocks" \
  "1|side.md:2: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
git -C "$REPO" switch -q main
commit_text notes.md $'line one\nmain change\nsee '"$FAKE_LINUX"$' here\n' "main path"
git -C "$REPO" push -q --no-verify origin main 2>/dev/null
git -C "$REPO" switch -q "$BRANCH"
commit_text notes.md $'line one\nbranch change\n' "branch"
git -C "$REPO" merge -q --no-commit origin/main >/dev/null 2>&1
printf 'line one\nresolved at %s\nsee %s here\n' "${SL}home${SL}bob${SL}build${SL}out.log" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
git -C "$REPO" commit -q --no-edit --no-verify
expect "a path a merge's own resolution adds blocks beside one the remote's main brings" \
  "1|notes.md:2: machine-specific path (Linux user path detected) (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
for i in 1 2 3; do printf 'branch %s\n' "$i" >"$REPO/b$i.md"; done
git -C "$REPO" add -A
git -C "$REPO" commit -q -m branch --no-verify
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
starts=()
for w in 20 40; do
  git -C "$REPO" switch -q -c "integ$w" main
  for ((i = 1; i <= w; i++)); do printf 'integ %s\n' "$i" >"$REPO/i$i.md"; done
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m "integ $w" --no-verify
  git -C "$REPO" push -q --no-verify origin "integ$w" 2>/dev/null
  git -C "$REPO" switch -q -c "merge$w" "$BRANCH"
  git -C "$REPO" merge -q --no-commit --no-ff "integ$w" >/dev/null 2>&1
  printf 'token=%s\n' "$FAKE_GHP" >"$REPO/resolved.md"
  git -C "$REPO" add resolved.md
  git -C "$REPO" commit -q --no-edit --no-verify
  expect "a pushed merge with a $w-file side blocks on its own token" \
    "1|resolved.md:1: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(GIT_TRACE2_EVENT="$WORK/trace.$w" push_check "$(git -C "$REPO" rev-parse HEAD)" "$ZERO")"
  starts+=("$(grep -c '"event":"start"' "$WORK/trace.$w")")
done
echo "measured: a pushed merge started ${starts[0]} git processes with a 20-file side, ${starts[1]} with a 40-file side"
expect "a pushed merge's git process count does not grow with the other side's diff" yes \
  "$( ((starts[0] > 0 && starts[1] - starts[0] <= 2)) && echo yes)"

ptree() {
  local blob
  blob="$(git -C "$REPO" hash-object -w --stdin)"
  printf '%s blob %s\t%s\n' "$1" "$blob" "$2" | git -C "$REPO" mktree
}
pcommit() {
  local tree=$1 p
  local -a args=()
  shift
  for p in "$@"; do args+=(-p "$p"); done
  git -C "$REPO" commit-tree "${args[@]}" -m plumbing "$tree"
}
on_remote() { git -C "$REPO" update-ref "refs/remotes/origin/$1" "$2"; }

new_repo
seed="$(git -C "$REPO" rev-parse HEAD)"
p1="$(pcommit "$(printf 'clean\n' | ptree 100644 t.txt)" "$seed")"
p2="$(pcommit "$(printf 'elsewhere' | ptree 120000 t.txt)" "$seed")"
on_remote p1 "$p1"
on_remote p2 "$p2"
merge="$(pcommit "$(printf 'clean\ntoken=%s\n' "$FAKE_GHP" | ptree 100644 t.txt)" "$p1" "$p2")"
expect "a token in a file a non-first parent holds as a symlink blocks" \
  "1|t.txt:2: secret or credential pattern: GitHub PAT (commit $(short "$merge"))
$HINT" "$(push_check "$merge" "$ZERO")"

p2="$(pcommit "$(printf 'token=%s' "$FAKE_GHP" | ptree 120000 t.txt)" "$seed")"
on_remote p2b "$p2"
merge="$(pcommit "$(printf 'token=%s' "$FAKE_GHP" | ptree 100644 t.txt)" "$p1" "$p2")"
expect "a symlink target turned into a regular file with the same bytes is judged" \
  "1|t.txt:1: secret or credential pattern: GitHub PAT (commit $(short "$merge"))
$HINT" "$(push_check "$merge" "$ZERO")"

new_repo
seed="$(git -C "$REPO" rev-parse HEAD)"
link="$(pcommit "$(printf 'elsewhere' | ptree 120000 t.txt)" "$seed")"
retyped="$(pcommit "$(printf 'clean\ntoken=%s\n' "$FAKE_GHP" | ptree 100644 t.txt)" "$link")"
expect "a pushed commit that turns a symlink into a regular file is judged whole" \
  "1|t.txt:2: secret or credential pattern: GitHub PAT (commit $(short "$retyped"))
$HINT" "$(push_check "$retyped" "$ZERO")"
file="$(pcommit "$(printf 'clean\n' | ptree 100644 t.txt)" "$seed")"
retyped="$(pcommit "$(printf 'token=%s' "$FAKE_GHP" | ptree 120000 t.txt)" "$file")"
expect "a pushed commit that turns a regular file into a symlink is not judged" "0|" \
  "$(push_check "$retyped" "$ZERO")"

b0="$(pcommit "$(printf 'MZ\0base\n' | ptree 100644 n.bin)" "$seed")"
b1="$(pcommit "$(printf 'MZ\0one\n' | ptree 100644 n.bin)" "$b0")"
b2="$(pcommit "$(printf 'MZ\0two\n' | ptree 100644 n.bin)" "$b0")"
on_remote b1 "$b1"
on_remote b2 "$b2"
merge="$(pcommit "$(printf 'MZ\0resolved\ntoken=%s\n' "$FAKE_GHP" | ptree 100644 n.bin)" "$b1" "$b2")"
expect "a binary file the merge's resolution changes is judged whole" \
  "1|n.bin:2: secret or credential pattern: GitHub PAT (commit $(short "$merge"))
$HINT" "$(push_check "$merge" "$ZERO")"

new_repo
printf 'MZ\0%s\n' "$FAKE_LINUX" >"$REPO/path.bin"
git -C "$REPO" add path.bin
git -C "$REPO" commit -q -m "path binary" --no-verify
expect "a non-merge commit's ordinary binary passes" "0|" "$(new_push)"
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/token.bin"
git -C "$REPO" add token.bin
git -C "$REPO" commit -q -m "token binary" --no-verify
expect "a non-merge commit's NUL file is judged whole" \
  "1|token.bin:1: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT" "$(new_push)"

new_repo
commit_text notes.md $'line one\nline two\ntoken='"$FAKE_GHP"$'\n' "plant"
blocked="1|notes.md:3: secret or credential pattern: GitHub PAT (commit $(short HEAD))
$HINT"
for key in checks.guardrails.pre-push-content.declined checks.git-hooks.declined; do
  git -C "$REPO" config "$key" true
  expect "$key does not switch the scan off" "$blocked" "$(new_push)"
  git -C "$REPO" config --unset "$key"
done

new_repo
base_sha="$(git -C "$REPO" rev-parse HEAD)"
commit_text notes.md $'line one\nline two\nclean addition\n' "clean"
tip_sha="$(git -C "$REPO" rev-parse HEAD)"
: >"$REPO/$base_sha"
: >"$REPO/$tip_sha"
expect "files named like the pushed base and tip SHAs do not stop a clean push" "0|" \
  "$(push_check "$tip_sha" "$base_sha")"
commit_text notes.md $'line one\nline two\nclean addition\ntoken='"$FAKE_GHP"$'\n' "plant"
planted="$(short HEAD)"
expect "files named like the pushed base and tip SHAs still let a planted token block" \
  "1|notes.md:4: secret or credential pattern: GitHub PAT (commit $planted)
$HINT" "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$base_sha")"

new_repo
add_empty_commits() {
  local i
  for ((i = 0; i < $1; i++)); do
    printf 'commit refs/heads/%s\ncommitter t <t@example.invalid> 0 +0000\ndata 0\n%s' "$BRANCH" "$([[ $i -gt 0 ]] || echo "from refs/heads/$BRANCH^0")"$'\n'
  done | git -C "$REPO" fast-import --quiet --force
}
long_scan() { printf 'guardrails: scanning %s commits for secrets and machine-specific paths before this push; expect about %s s. Let it finish.' "$1" "$2"; }
rate=13
! command -v gitleaks >/dev/null 2>&1 || rate=50
add_empty_commits "$((rate * 10))"
expect "a push of as many commits as ten seconds scan prints no notice" "0|" "$(new_push)"
add_empty_commits 1
expect "one commit more names the number of commits and the expected time, once" "0|$(long_scan "$((rate * 10 + 1))" 10)" "$(new_push)"

new_repo
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/draft.md"
got="$(cd "$REPO" && bash "$CHECK" --worktree 2>&1 >/dev/null)"
expect "--worktree judges an untracked file" "1|draft.md:1: secret or credential pattern: GitHub PAT" \
  "$?|$(head -1 <<<"$got")"

new_repo
for i in $(seq 1 20); do
  printf 'entry %s\n' "$i" >>"$REPO/notes.md"
  printf '# Part %s\n\nSome prose for part %s.\n' "$i" "$i" >"$REPO/part-$i.md"
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m "part $i" --no-verify
done
expect "the entry passes a clean 20-commit push" "0|" "$(new_push)"

new_repo
for i in $(seq 1 28); do
  printf '# Part %s\n\nSome prose for part %s.\n' "$i" "$i" >"$REPO/part-$i.md"
done
git -C "$REPO" add -A
git -C "$REPO" commit -q -m "28 files" --no-verify
{ time got="$(new_push)"; } 2>"$WORK/cpu"
took_ms="$(read_cpu_ms "$WORK/cpu")"
echo "measured: pre-push-content took ${took_ms} ms of CPU time on one 28-file commit"
expect "the entry passes the 28-file push" "0|" "$got"
expect "the 28-file push uses at most 3 s of CPU time, the pre-push budget of check-placement" yes "$( ((took_ms <= 3000)) && echo yes)"

new_repo
commit_text notes.md $'line one\ntoken='"$FAKE_GHP"$'\n' "plant"
sha="$(git -C "$REPO" rev-parse HEAD)"
printf '%s:notes.md:secret-github-pat:2\nnotes.md:secret-github-pat:2\n' "$sha" >"$REPO/.gitleaksignore"
expect ".gitleaksignore does not bypass pre-push detection" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT (commit $(short "$sha"))" \
  "$(head -1 <<<"$(new_push)")"

NO_GL="$WORK/no-gitleaks"
mkdir -p "$NO_GL"
for b in git awk grep sed sort cut tr cat cmp wc head uniq mktemp rm mkdir cp mv dirname basename sh; do
  p="$(real_tool::path "$b" 2>/dev/null || true)"
  if [[ -n "$p" ]]; then
    printf '#!%s\nexec %q "$@"\n' "$BASH" "$p" >"$NO_GL/$b"
    chmod +x "$NO_GL/$b"
  fi
done
new_repo
commit_text notes.md $'line one\ntoken='"$FAKE_GHP"$'\n' "plant"
sha="$(git -C "$REPO" rev-parse HEAD)"
err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\n' "$BRANCH" "$sha" "$BRANCH" "$ZERO" |
  PATH="$NO_GL" "$BASH" "$CHECK" origin "$WORK/r$n.git" 2>&1 >/dev/null)"
rc=$?
expect "pre-push falls back and blocks a planted token when gitleaks is absent" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT (commit $(short "$sha"))" \
  "$rc|$(head -1 <<<"$err")"
err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\n' "$BRANCH" "$sha" "$BRANCH" "$ZERO" |
  PATH="$NO_GL" CLAUDECODE=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing GIT_CONFIG_VALUE_0=gitleaks "$BASH" "$CHECK" origin "$WORK/r$n.git" 2>&1 >/dev/null)"
rc=$?
expect "pre-push checks.skipmissing=gitleaks cannot bypass detection when gitleaks is absent" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT (commit $(short "$sha"))" \
  "$rc|$(head -1 <<<"$err")"

new_repo
commit_text old.md $'line one of unchanged context\nline two of unchanged context\nline three of unchanged context\nline four of unchanged context\n'"$FAKE_LINUX"$'\n' "seed path"
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
base_sha="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" mv old.md moved.md
printf 'line one of unchanged context\nline two of unchanged context\nline three of unchanged context\nline four of unchanged context\n  %s\n' "$FAKE_LINUX" >"$REPO/moved.md"
git -C "$REPO" add moved.md
git -C "$REPO" commit -q -m "rename and reindent" --no-verify
expect "pre-push passes a renamed and reindented file carrying an existing machine path" \
  "0|" "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$base_sha")"

new_repo
commit_text cross.md "$FAKE_LINUX"$'\nkeep one\nkeep two\nkeep three\n' "seed cross-hunk"
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
base_sha="$(git -C "$REPO" rev-parse HEAD)"
commit_text cross.md $'keep one\nkeep two\nkeep three\n  '"$FAKE_LINUX"$'\n' "move and reindent across hunks"
expect "pre-push passes a machine path moved and reindented across separate -U0 hunks" \
  "0|" "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$base_sha")"

new_repo
git -C "$REPO" config diff.hide.textconv true
printf '*.sec diff=hide\n' >"$REPO/.gitattributes"
git -C "$REPO" add .gitattributes
rm -f "$REPO/.gitattributes"
printf 'token=%s\n' "$FAKE_GHP" >"$REPO/hidden.sec"
git -C "$REPO" add hidden.sec
git -C "$REPO" commit -q -m "index-only textconv hide" --no-verify
expect "pre-push blocks a planted token even under an index-only textconv driver" \
  "1|hidden.sec:1: secret or credential pattern: GitHub PAT (commit $(short HEAD))" \
  "$(head -1 <<<"$(new_push)")"

new_repo
git -C "$REPO" config log.abbrevCommit true
git -C "$REPO" config format.pretty oneline
commit_text notes.md $'line one\ntoken='"$FAKE_GHP"$'\n' "abbrev pretty"
expect "pre-push blocks a planted token even with log.abbrevCommit=true and format.pretty=oneline" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT (commit $(short HEAD))" \
  "$(head -1 <<<"$(new_push)")"

new_repo
git -C "$REPO" config color.diff always
git -C "$REPO" config diff.noprefix true
git -C "$REPO" config diff.mnemonicPrefix true
git -C "$REPO" config diff.srcPrefix old/
git -C "$REPO" config diff.dstPrefix new/
commit_text colored.md $'line one\ntoken='"$FAKE_GHP"$'\n' "colored diff"
expect "pre-push blocks a planted token with color.diff=always and custom diff prefixes" \
  "1|colored.md:2: secret or credential pattern: GitHub PAT (commit $(short HEAD))" \
  "$(head -1 <<<"$(new_push)")"

new_repo
git -C "$REPO" switch -q --orphan unrelated
commit_text notes.md $'clean\n' "unrelated root"
expect "a branch without shared history and nothing to find passes" "0|" "$(new_push)"
commit_text token.md "token=$FAKE_GHP"$'\n' "token"
unrelated="$(short HEAD)"
commit_text token.md $'clean\n' "remove token"
unrelated_findings="1|token.md:1: secret or credential pattern: GitHub PAT (commit $unrelated)
$HINT"
expect "a branch without shared history is checked through its whole history" "$unrelated_findings" "$(new_push)"
git -C "$REPO" remote set-head origin --delete
git -C "$REPO" update-ref -d refs/remotes/origin/main
git -C "$REPO" remote set-url origin "$WORK/absent.git"
expect "a push to a remote without a known default branch is checked the same way" "$unrelated_findings" "$(new_push)"

mkdir -p "$WORK/copy/lefthook"
cp -R "$HERE" "$PLUGIN/lib" "$WORK/copy/lefthook"
cp -R "$PLUGIN/../path-detection" "$WORK/copy"
partial="$WORK/copy/lefthook/${HERE##*/}"
rm "$partial/push-destination.sh"
out="$(CHECK="$partial/pre-push-content.sh" new_push)"
expect "without push-destination.sh the scan stops and names the fix" "1|yes" \
  "${out%%|*}|$(grep -q "push-destination.sh is missing in $partial, .*Fix: copy it there" <<<"$out" && echo yes)"
cp "$HERE/push-destination.sh" "$partial"
expect "copying push-destination.sh there clears that" "$unrelated_findings" "$(CHECK="$partial/pre-push-content.sh" new_push)"

echo "pre-push-content: $PASS passed, $FAIL failed"
((FAIL == 0))
