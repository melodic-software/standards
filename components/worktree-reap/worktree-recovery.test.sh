#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEST_TMPDIR="$(mktemp -d)" || exit 1
trap 'rm -rf -- "$TEST_TMPDIR"' EXIT
export HOME="$TEST_TMPDIR" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0
# shellcheck source=test-helpers.sh
source "$SCRIPT_DIR/test-helpers.sh"
# shellcheck source=lib/worktree-facts.sh
source "$SCRIPT_DIR/lib/worktree-facts.sh"
# shellcheck source=lib/worktree-recovery.sh
source "$SCRIPT_DIR/lib/worktree-recovery.sh"
with_timeout() {
  [[ "$1" == 120 && "$2" == gzip ]] || return 1
  shift 2
  gzip "$@"
}

repo="$(mkrepo)" || exit 1
head="$(git -C "$repo" rev-parse HEAD)" || exit 1
blob="$(printf blob | git -C "$repo" hash-object -w --stdin)" || exit 1
dir="$TEST_TMPDIR/archive"
old=1577836800
stamp="$(recovery_stamp "$old")"
late=$((old + 91 * 86400))
prefix="refs/reaped/$stamp"
printf 'kept\n' >"$repo/notes"
write() { recovery_write "$repo" "$repo" "$1" "$head" "${2:-$dir}" "$old" 2 1; }
exists() { [[ -e "$1" || -L "$1" ]] && printf yes || printf no; }
oid() { git -C "$repo" rev-parse -q --verify "$1" || true; }

write feat/old || exit 1
archive="$RECOVERY_ARCHIVE"
valid() { recovery_valid "$repo" feat/old "$head" "$old" && printf yes || printf no; }
assert_eq "the new archive and direct ref pass the final check" yes "$(valid)"
git -C "$repo" symbolic-ref "$prefix/feat/old" refs/heads/main
assert_eq "a symbolic ref resolving to the same commit does not pass" no "$(valid)"
git -C "$repo" update-ref --no-deref "$prefix/feat/old" "$blob"
assert_eq "a changed ref does not pass" no "$(valid)"
git -C "$repo" update-ref "$prefix/feat/old" "$head"
assert_eq "restoring the direct ref leaves the archive intact" yes "$(valid)"
cp -p "$archive" "$archive.copy" && mv -- "$archive.copy" "$archive" || exit 1
assert_eq "a replacement preserving archive size and mtime does not pass" no "$(valid)"
touch -d "@$old" "$archive"
recovery_expire "$repo" "$dir" "$((old + 30 * 86400))"
assert_eq "the archive survives exactly 30 days" yes "$(exists "$archive")"
recovery_expire "$repo" "$dir" "$((old + 30 * 86400 + 1))"
assert_eq "only the archive expires after 30 days" "no $head" "$(exists "$archive") $(oid "$prefix/feat/old")"
recovery_expire "$repo" "$dir" "$((old + 90 * 86400))"
assert_eq "the ref survives exactly 90 days" "$head" "$(oid "$prefix/feat/old")"
recovery_expire "$repo" "$dir" "$late"
assert_eq "the direct ref expires after 90 days" "" "$(oid "$prefix/feat/old")"

write offline || exit 1
touch -d "@$old" "$RECOVERY_ARCHIVE"
recovery_expire "$repo" "$dir" "$late"
assert_eq "an offline run expires the archive before its ref" "2 2" "$RECOVERY_EXPIRED_ARCHIVES $RECOVERY_EXPIRED_REFS"

head -c 2097152 /dev/zero >"$repo/large"
recovery_write "$repo" "$repo" compressed "$head" "$dir" "$old" 1 1 || exit 1
touch -d "@$old" "$RECOVERY_ARCHIVE"
max_archive_mib=1 recovery_expire "$repo" "$dir" "$late"
assert_eq "the cap applies to compressed bytes at write and expiry" "no:" "$(exists "$RECOVERY_ARCHIVE"):$(oid "$prefix/compressed")"
rm -- "$repo/large"

write edited || exit 1
edited="$RECOVERY_ARCHIVE"
for bad in "$prefix/blob" "$prefix/bad" "$prefix/mismatch" refs/reaped/0000/short refs/reaped/20200230T000000Z/day; do
  git -C "$repo" update-ref "$bad" "$head"
done
git -C "$repo" update-ref "$prefix/blob" "$blob"
git -C "$repo" symbolic-ref "$prefix/symbolic" refs/heads/main
bad="$dir/$(recovery_name "$repo" "$stamp" bad)"
mismatch="$dir/$(recovery_name "$repo" "$stamp" mismatch)"
cp "$edited" "$mismatch"
touch -d "@$old" "$mismatch"
for file in "$bad" "$dir/0000.tar.gz" "$dir/$stamp-old.tar.gz" "$dir/$(recovery_name "$repo" "$stamp" orphan)"; do
  printf 'private\n' >"$file"
  touch -d "@$old" "$file"
done
recovery_expire "$repo" "$dir" "$late"
assert_eq "malformed dates, symbolic refs and non-commits survive" "7 $head" \
  "$(git -C "$repo" for-each-ref --format=x refs/reaped/ | grep -c x) $(oid refs/heads/main)"
assert_eq "unrelated, damaged, mismatched and recently modified archives survive" 6 \
  "$(find "$dir" -name '*.tar.gz' -type f | grep -c .)"
if write bad; then _fail_with "collision" "an existing archive was replaced"; fi
assert_eq "a write collision preserves the existing file" private "$(cat "$bad")"

git -C "$repo" update-ref "$prefix/race" "$head"
touch -d "@$old" "$edited"
race_bin="$TEST_TMPDIR/race-bin"
git_stub "$race_bin" <<EOF
*" update-ref --no-deref -d $prefix/race "*)
  "$(command -v git)" -C "$repo" update-ref "$prefix/race" "$blob"
  exec "$(command -v git)" "\$@" ;;
EOF
cat >"$race_bin/gzip" <<EOF
#!/usr/bin/env bash
"$(command -v gzip)" "\$@" || exit 1
if [[ "\$3" == "${edited##*/}" ]]; then
  printf 'replacement\n' >swap
  touch -d "@$old" swap
  mv -- swap "\$3"
fi
EOF
chmod +x "$race_bin/gzip"
PATH="$race_bin:$PATH" recovery_expire "$repo" "$dir" "$late" 2>/dev/null
assert_eq "a ref moved after enumeration survives" "$blob" "$(oid "$prefix/race")"
assert_eq "a file replaced while reading the manifest survives" replacement "$(cat "$edited")"

outside="$TEST_TMPDIR/outside"
redirect="$TEST_TMPDIR/redirect"
mkdir -p "$outside/store"
case "$OSTYPE" in
  msys* | cygwin*)
    export MSYS="winsymlinks:nativestrict${MSYS:+ $MSYS}"
    TARGET="$(cygpath -aw "$outside")" LINK="$(cygpath -aw "$redirect")" powershell.exe -NoProfile -NonInteractive \
      -Command 'New-Item -ItemType Junction -Path $env:LINK -Target $env:TARGET -ErrorAction Stop | Out-Null' || exit 1
    ;;
  *) ln -s "$outside" "$redirect" || exit 1 ;;
esac
write nested "$outside/store" || exit 1
touch -d "@$old" "$RECOVERY_ARCHIVE"
git -C "$repo" update-ref "refs/reaped/gone/$stamp/redirect" "$head" || exit 1
recovery_expire "$repo" "$redirect/store" "$late"
assert_eq "an ancestor redirect prevents expiry" "yes $head" "$(exists "$RECOVERY_ARCHIVE") $(oid "$prefix/nested")"
assert_eq "a redirected archive directory still permits gone ref expiry" "" "$(oid "refs/reaped/gone/$stamp/redirect")"
if write redirect "$redirect/new"; then _fail_with "redirect" "wrote through an ancestor link"; fi
assert_eq "a redirected root cannot create directories" no "$(exists "$outside/new")"
leaf="$dir/$(recovery_name "$repo" "$stamp" linked)"
if ln -s "$outside/missing" "$leaf" 2>/dev/null && [[ -L "$leaf" ]]; then
  if write linked; then _fail_with "dangling link" "wrote through a dangling link"; fi
  assert_eq "a dangling archive link stays intact" "yes no" "$(exists "$leaf") $(exists "$outside/missing")"
else
  skip_case "cannot create a dangling file symlink on this host"
fi

nested_repo="$repo/sub-nested-repo"
mkdir -p "$nested_repo"
git -C "$nested_repo" init -q -b main >/dev/null 2>&1
git -C "$nested_repo" config user.email t@t.t
git -C "$nested_repo" config user.name t
git -C "$nested_repo" config commit.gpgsign false
printf 'nested payload\n' >"$nested_repo/inside.txt"
git -C "$nested_repo" add inside.txt
git -C "$nested_repo" commit -qm nested >/dev/null 2>&1
write feat/nested-repo
assert_exit "recovery_write handles a nested git repository without tar entry-count mismatch" 0 "$?"
assert_eq "recovery archive preserves files inside the nested git repository" "nested payload" \
  "$(tar -xzOf "$RECOVERY_ARCHIVE" sub-nested-repo/inside.txt 2>/dev/null)"
mkdir "$TEST_TMPDIR/lists"
find() { return 1; }
TMPDIR="$TEST_TMPDIR/lists" recovery_list_files "$repo" "$TEST_TMPDIR/listed"
assert_exit "a nested folder that cannot be listed fails the listing" 1 "$?"
unset -f find
assert_eq "a failed listing leaves no temporary file" "" "$(ls -A "$TEST_TMPDIR/lists")"
rm -rf -- "$nested_repo"

printf 'original\n' >"$repo/tracked.txt"
printf 'doomed\n' >"$repo/deleted.txt"
git -C "$repo" add tracked.txt deleted.txt
git -C "$repo" commit -qm tracked >/dev/null 2>&1
head="$(git -C "$repo" rev-parse HEAD)"
printf 'edited\n' >"$repo/tracked.txt"
printf 'staged\n' >"$repo/staged.txt"
git -C "$repo" add staged.txt
rm -- "$repo/deleted.txt"
write feat/tracked-edits
assert_exit "recovery_write archives a worktree with tracked edits" 0 "$?"
assert_eq "recovery archive holds the edited contents of a tracked file" "edited" \
  "$(tar -xzOf "$RECOVERY_ARCHIVE" tracked.txt 2>/dev/null)"
assert_eq "recovery archive holds a staged new file" "staged" \
  "$(tar -xzOf "$RECOVERY_ARCHIVE" staged.txt 2>/dev/null)"
assert_contains "TRACKED.patch records the tracked deletion" \
  "$(tar -xzOf "$RECOVERY_ARCHIVE" TRACKED.patch 2>/dev/null)" "deleted file mode"
assert_contains "INDEX.patch records the staged state" \
  "$(tar -xzOf "$RECOVERY_ARCHIVE" INDEX.patch 2>/dev/null)" "+staged"

RECOVERY_REFS=0 RECOVERY_ARCHIVES=0 RECOVERY_ARCHIVES_KIB=0
recovery_count "$repo" "$dir"
assert_eq "recovery_count adds the number and size of the regular archives" \
  "$(find "$dir" -maxdepth 1 -name '*.tar.gz' -type f -exec du -k {} + | awk '{ n++; s += $1 } END { print n, s }')" \
  "$RECOVERY_ARCHIVES $RECOVERY_ARCHIVES_KIB"
mkdir "$TEST_TMPDIR/no-archives"
RECOVERY_ARCHIVES=0 RECOVERY_ARCHIVES_KIB=0
recovery_count "$repo" "$TEST_TMPDIR/no-archives"
assert_eq "recovery_count counts nothing in a folder without archives" "0 0" "$RECOVERY_ARCHIVES $RECOVERY_ARCHIVES_KIB"

repo="$(mkrepo)" || exit 1
head="$(git -C "$repo" rev-parse HEAD)"
RECOVERY_REFS=0
gone_prefix="refs/reaped/gone/$stamp"
assert_eq "a worktree branch named gone/topic keeps its natural archive slug" \
  "gone/topic" "$(recovery_branch_slug gone/topic "$head" "$repo")"
for branch in 'topic+a' 'topic=a' 'topic-a' 'topic-a' 'topic@a/sub' 'fix/étrange!' "$(printf '%0240d' 1)/long-name"; do
  recovery_write_ref "$repo" "$branch" "$head" "$old"
  assert_exit "write a unique recovery ref for $branch" 0 "$?"
  assert_eq "new recovery is a direct commit for $branch" "$head" "$(oid "${RECOVERY_REF:-}")"
  if [[ "$branch" == topic+a ]]; then
    hash="$(printf '%s' 'topic+a' | git -C "$repo" hash-object --stdin)" || exit 1
    assert_eq "the sanitized slug uses the full hash of topic+a" "$gone_prefix/topic-a-$hash" "$RECOVERY_REF"
  fi
done
assert_eq "collisions never overwrite a ref and all writes count" "7 7" \
  "$RECOVERY_REFS $(git -C "$repo" for-each-ref --format=x "$gone_prefix/" | grep -c x)"
git -C "$repo" update-ref "$prefix/feat/worktree" "$head"
git -C "$repo" update-ref "$prefix/gone/legacy-topic" "$head"
git -C "$repo" symbolic-ref "$gone_prefix/alias" refs/heads/main
git -C "$repo" update-ref refs/reaped/gone/20200230T000000Z/invalid "$head"
recovery_expire_refs "$repo" "$late"
assert_eq "ref-only expiry skips worktree refs, legacy gone/* worktree refs, symbolic refs and malformed dates" \
  "$prefix/feat/worktree $prefix/gone/legacy-topic $gone_prefix/alias refs/reaped/gone/20200230T000000Z/invalid" \
  "$(git -C "$repo" for-each-ref --format='%(refname)' refs/reaped/ | paste -sd ' ')"
write protected || exit 1
write gone/legacy-archive || exit 1
WORKTREE_RECOVERY_REF_DAYS=1 recovery_expire_refs "$repo" 1578009600
assert_eq "ref-only expiry with short retention preserves two-day-old legacy gone/* worktree ref" \
  "$head" "$(oid "$prefix/gone/legacy-archive")"
WORKTREE_RECOVERY_REF_DAYS=1 recovery_expire "$repo" "$dir" 1578009600
assert_eq "short ref retention leaves an archive and its ref together" "yes $head" "$(exists "$RECOVERY_ARCHIVE") $(oid "$prefix/gone/legacy-archive")"
git -C "$repo" update-ref "$gone_prefix/short" "$head" || exit 1
WORKTREE_RECOVERY_REF_DAYS=1 recovery_expire "$repo" "$TEST_TMPDIR/no-archives" 1578009600
assert_eq "a moved archive directory preserves a two-day-old worktree ref" "$head" "$(oid "$prefix/protected")"
assert_eq "a moved archive directory preserves a two-day-old legacy gone/* worktree ref" "$head" "$(oid "$prefix/gone/legacy-archive")"
assert_eq "short ref retention expires gone refs independently of archives" "" "$(oid "$gone_prefix/short")"
WORKTREE_RECOVERY_REF_DAYS=1 recovery_expire "$repo" "$TEST_TMPDIR/no-archives" "$((old + 30 * 86400))"
assert_eq "the worktree ref survives exactly 30 days after a directory change" "$head" "$(oid "$prefix/protected")"
git -C "$repo" update-ref "$gone_prefix/long" "$head"
recovery_expire "$repo" "$dir" "$late"
assert_eq "full recovery expiry removes old gone refs" "" "$(oid "$gone_prefix/long")"

mkdir -p "$repo/.git/refs/reaped/gone"
if ln -s "$outside" "$repo/.git/refs/reaped/gone/20200102T000000Z" 2>/dev/null && [[ -L "$repo/.git/refs/reaped/gone/20200102T000000Z" ]]; then
  recovery_write_ref "$repo" link "$head" 1577923200
  assert_exit "a symlink in the recovery path blocks creation" 1 "$?"
  assert_eq "recovery never writes through the link" no "$(exists "$outside/link")"
else
  skip_case "cannot create a directory symlink on this host"
fi

unlisted="$(mkrepo)" || exit 1
git -C "$unlisted" update-ref "$prefix/feat/listed" HEAD
broken="$TEST_TMPDIR/broken"
mkdir "$broken"
printf '#!%s\n[[ "$*" != *" for-each-ref "* ]] || exit 128\nexec %q "$@"\n' "$BASH" "$(command -v git)" >"$broken/git"
chmod +x "$broken/git"
err="$(PATH="$broken:$PATH" recovery_expire "$unlisted" "$TEST_TMPDIR/no-archives" "$late" 2>&1)"
assert_exit "a failed listing of the recovery refs fails the expiry" 1 "$?"
assert_contains "the failed listing of the recovery refs is named" "$err" "git could not list the recovery refs of $unlisted"
recovery_expire "$unlisted" "$TEST_TMPDIR/no-archives" "$late"
assert_eq "a listing that works expires the ref" "" "$(git -C "$unlisted" for-each-ref refs/reaped/)"

[[ $FAILED -eq 0 ]]
