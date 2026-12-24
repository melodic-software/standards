#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT
unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT "${!GIT_CONFIG_KEY_@}" "${!GIT_CONFIG_VALUE_@}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/pre-push-identity.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"
if SH="$(command -v dash)"; then
  echo "running the hook under $SH"
else
  SH="sh"
  echo "note: dash is not on PATH, so the hook runs under sh"
fi

WORK="$(mktemp -d)" || exit 2
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL="$WORK/no-global" GIT_CONFIG_NOSYSTEM=1

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"

BRANCH="feat/identity-test"
ZERO=0000000000000000000000000000000000000000

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q --bare -b main "$WORK/r$n.git"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name "Jane Doe"
  git -C "$REPO" config user.email "jane@melodic.software"
  git -C "$REPO" config commit.gpgsign false
  printf 'seed\n' >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  git -C "$REPO" commit -q -m "chore: seed" --no-verify
  git -C "$REPO" remote add origin "$WORK/r$n.git"
  git -C "$REPO" push -q --no-verify origin main 2>/dev/null
  git -C "$REPO" remote set-head origin main >/dev/null
  git -C "$REPO" switch -q -c "$BRANCH"
}

commit_as() {
  local an="$1" ae="$2" cn="${3:-$1}" ce="${4:-$2}" msg="${5:-feat: change}"
  printf '%s\n' "$msg" >>"$REPO/notes.md"
  git -C "$REPO" add notes.md
  GIT_AUTHOR_NAME="$an" GIT_AUTHOR_EMAIL="$ae" \
    GIT_COMMITTER_NAME="$cn" GIT_COMMITTER_EMAIL="$ce" \
    git -C "$REPO" commit -q -m "$msg" --no-verify
}

short() { git -C "$REPO" rev-parse --short=12 "$1"; }

push_check() {
  local err rc
  err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\n' "$BRANCH" "$1" "$BRANCH" "$2" |
    "$SH" "$CHECK" "${3:-origin}" "${4:-$WORK/r$n.git}" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

new_push() { push_check "$(git -C "$REPO" rev-parse HEAD)" "$ZERO"; }

new_repo
commit_as "Jane Doe" "jane@melodic.software"
expect "a real contributor identity passes when signing is off" "0|" "$(new_push)"

new_repo
commit_as "Alice Dev" "123456+alice-dev@users.noreply.github.com" "GitHub" "noreply@github.com"
commit_as "dependabot[bot]" "49699333+dependabot[bot]@users.noreply.github.com" "GitHub" "noreply@github.com"
commit_as "José García" "jose@melodic.software"
expect "GitHub noreply, bot, and UTF-8 identities pass" "0|" "$(new_push)"

for bad_email in \
  "t@t.t" \
  "dev@example.com" \
  "dev@sub.example.org" \
  "dev@example.net" \
  "t@example.invalid" \
  "user@host.local" \
  "user@host.localdomain" \
  "user@foo.test" \
  "user@localhost" \
  "test@test.com" \
  "placeholder@melodic.software" \
  "not-an-email"; do
  new_repo
  commit_as "Jane Doe" "$bad_email" "Jane Doe" "jane@melodic.software"
  out="$(new_push)"
  expect "placeholder or invalid author email $bad_email blocks" "1|yes" \
    "${out%%|*}|$(grep -qF "$(short HEAD): author email" <<<"$out" && echo yes || echo no)"
done

for bad_name in "t" "test" "test user" "testuser" "Your Name" "Unknown" "placeholder" "nobody"; do
  new_repo
  commit_as "$bad_name" "jane@melodic.software" "Jane Doe" "jane@melodic.software"
  out="$(new_push)"
  expect "placeholder author name $bad_name blocks" "1|yes" \
    "${out%%|*}|$(grep -qF "$(short HEAD): author name" <<<"$out" && echo yes || echo no)"
done

new_repo
commit_as "Jane Doe" "jane@melodic.software" "t" "t@t.t"
out="$(new_push)"
expect "placeholder committer blocks even when author is real" "1|yes|yes" \
  "${out%%|*}|$(grep -qF "$(short HEAD): committer name" <<<"$out" && echo yes || echo no)|$(grep -qF "$(short HEAD): committer email" <<<"$out" && echo yes || echo no)"
expect "failure output never mentions no-verify" "no" \
  "$(grep -qi 'no-verify' <<<"$out" && echo yes || echo no)"

new_repo
commit_as "t" "t@t.t"
git -C "$REPO" push -q --no-verify origin "$BRANCH" 2>/dev/null
old="$(git -C "$REPO" rev-parse HEAD)"
commit_as "Jane Doe" "jane@melodic.software"
expect "commits already on the remote are not judged again" "0|" \
  "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$old")"

new_repo
commit_as "t" "t@t.t"
planted="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" update-ref "refs/remotes/origin/$BRANCH" HEAD
git init -q --bare "$WORK/other$n.git"
refused_commit() { grep -c "^${planted:0:12}: author email" <<<"$1"; }
out="$(push_check "$planted" "$ZERO" origin "$WORK/other$n.git")"
expect "a push to a second URL of origin judges a commit that only origin's fetch URL holds" "1|1" \
  "${out%%|*}|$(refused_commit "$out")"
out="$(push_check "$planted" "$ZERO" "$WORK/other$n.git" "$WORK/other$n.git")"
expect "a push to the URL of no remote judges a commit that origin holds" "1|1" "${out%%|*}|$(refused_commit "$out")"
out="$(push_check "$planted" "$ZERO" origin "$WORK/elsewhere.git")"
expect "a refused push to a destination that git cannot read says so" "1|1|yes" \
  "${out%%|*}|$(refused_commit "$out")|$(grep -q 'git ls-remote could not read the push destination' <<<"$out" && echo yes)"
git -C "$REPO" push -q --no-verify "$WORK/other$n.git" "HEAD:refs/heads/held" 2>/dev/null
expect "a commit that the second URL of origin already holds is not judged again" "0|" \
  "$(push_check "$planted" "$ZERO" origin "$WORK/other$n.git")"
expect "a commit that origin holds is not judged again when the push names origin's URL" "0|" \
  "$(push_check "$planted" "$ZERO" "$WORK/r$n.git")"

git init -q --bare "$WORK/unfetched$n.git"
git -C "$REPO" push -q --no-verify "$WORK/unfetched$n.git" "HEAD:refs/heads/held" 2>/dev/null
git -C "$REPO" remote add unfetched "$WORK/unfetched$n.git"
expect "a commit that a remote without tracking refs already holds is not judged again" "0|" \
  "$(push_check "$planted" "$ZERO" unfetched "$WORK/unfetched$n.git")"

new_repo
commit_as "t" "t@t.t"
planted="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" push -q --no-verify origin HEAD:main 2>/dev/null
git init -q --bare "$WORK/fork$n.git"
commit_as "Jane Doe" "jane@melodic.software"
out="$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$ZERO" origin "$WORK/fork$n.git")"
expect "a published commit that the fork lacks is refused, with the advice to update the fork" "1|1|yes" \
  "${out%%|*}|$(refused_commit "$out")|$(grep -q 'bring the push destination up to date' <<<"$out" && echo yes)"
git -C "$WORK/r$n.git" push -q "$WORK/fork$n.git" main 2>/dev/null
expect "updating the fork clears that" "0|" \
  "$(push_check "$(git -C "$REPO" rev-parse HEAD)" "$ZERO" origin "$WORK/fork$n.git")"

mkdir "$WORK/partial"
cp "$CHECK" "$HERE"/{push-destination.sh,commit-identity.awk} "$WORK/partial"
for part in push-destination.sh commit-identity.awk; do
  rm "$WORK/partial/$part"
  out="$(CHECK="$WORK/partial/pre-push-identity.sh" new_push)"
  expect "without $part the guard stops and names the fix" "1|yes" \
    "${out%%|*}|$(grep -q "$part is missing in $WORK/partial, .*Fix: copy it there" <<<"$out" && echo yes)"
  cp "$HERE/$part" "$WORK/partial"
  expect "copying $part there clears that" "0|" "$(CHECK="$WORK/partial/pre-push-identity.sh" new_push)"
done

expect "a branch deletion passes" "0|" "$(push_check "$ZERO" "$(git -C "$REPO" rev-parse HEAD)")"

err="$(cd "$REPO" && printf '' | "$SH" "$CHECK" origin "$WORK/r$n.git" 2>&1 >/dev/null)"
expect "empty stdin passes" "0|" "$?|$err"

new_repo
commit_as "Jane Doe" "t@t.t"
err="$(cd "$REPO" && printf 'refs/heads/%s %s refs/heads/%s %s\r\n' "$BRANCH" "$(git -C "$REPO" rev-parse HEAD)" "$BRANCH" "$ZERO" |
  "$SH" "$CHECK" origin "$WORK/r$n.git" 2>&1 >/dev/null)"
expect "CRLF stdin lines from Windows still block bad commits" "1|yes" \
  "$?|$(grep -qF "$(short HEAD): author email" <<<"$err" && echo yes || echo no)"

new_repo
parent="$(git -C "$REPO" rev-parse HEAD)"
tree="$(git -C "$REPO" rev-parse 'HEAD^{tree}')"
no_nl="$(GIT_AUTHOR_NAME="Jane Doe" GIT_AUTHOR_EMAIL="jane@melodic.software" \
  GIT_COMMITTER_NAME="Jane Doe" GIT_COMMITTER_EMAIL="jane@melodic.software" \
  git -C "$REPO" commit-tree "$tree" -p "$parent" < <(printf 'subject without trailing newline'))"
expect "a commit message with no trailing newline parses cleanly" "0|" "$(push_check "$no_nl" "$ZERO")"

new_repo
commit_as "Jane Doe" "jane@melodic.software"
git -C "$REPO" config commit.gpgsign true
out="$(new_push)"
expect "unsigned commit blocks when commit.gpgsign is true" "1|yes" \
  "${out%%|*}|$(grep -qF "$(short HEAD): unsigned commit (commit.gpgsign is true)" <<<"$out" && echo yes || echo no)"

new_repo
git -C "$REPO" config commit.gpgsign true
parent="$(git -C "$REPO" rev-parse HEAD)"
tree="$(git -C "$REPO" rev-parse 'HEAD^{tree}')"
spoofed="$(GIT_AUTHOR_NAME="Jane Doe" GIT_AUTHOR_EMAIL="jane@melodic.software" \
  GIT_COMMITTER_NAME="Jane Doe" GIT_COMMITTER_EMAIL="jane@melodic.software" \
  git -C "$REPO" commit-tree "$tree" -p "$parent" -m $'feat: spoof\n\ngpgsig -----BEGIN SSH SIGNATURE-----\n fake\n -----END SSH SIGNATURE-----')"
out="$(push_check "$spoofed" "$ZERO")"
expect "gpgsig inside commit message body does not satisfy signature check" "1|yes" \
  "${out%%|*}|$(grep -qF "$(short "$spoofed"): unsigned commit" <<<"$out" && echo yes || echo no)"

signed_oid="$(
  printf 'tree %s\nparent %s\nauthor Jane Doe <jane@melodic.software> 1700000000 +0000\ncommitter Jane Doe <jane@melodic.software> 1700000000 +0000\ngpgsig -----BEGIN SSH SIGNATURE-----\n U1NIU0lHAAAA\n -----END SSH SIGNATURE-----\n\nfeat: signed commit\n' \
    "$tree" "$parent" | git -C "$REPO" hash-object -t commit -w --stdin
)"
expect "a commit carrying a gpgsig header passes when commit.gpgsign is true" "0|" \
  "$(push_check "$signed_oid" "$ZERO")"

new_repo
for i in $(seq 1 10); do
  commit_as "Jane Doe" "jane@melodic.software" "Jane Doe" "jane@melodic.software" "feat: commit $i"
done
{ time got="$(new_push)"; } 2>"$WORK/cpu"
took_ms="$(read_cpu_ms "$WORK/cpu")"
echo "measured: pre-push-identity took ${took_ms} ms of CPU time on 10 commits"
expect "10-commit clean push passes" "0|" "$got"
expect "10-commit push uses at most 500 ms of CPU time" yes "$( ((took_ms <= 500)) && echo yes)"

echo "pre-push-identity: $PASS passed, $FAIL failed"
((FAIL == 0))
