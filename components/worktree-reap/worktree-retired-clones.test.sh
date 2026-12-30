#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG

# shellcheck source=worktree-reap-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/worktree-reap-test-fixtures.sh"

TEST_TMPDIR="$(physical_dir "$TEST_TMPDIR")"
GITHUB="$TEST_TMPDIR/github"
GHQ="$TEST_TMPDIR/ghq"
CLONES="$GHQ/github.com/acme"
WT_ROOT="$TEST_TMPDIR/worktrees"
STATES="$TEST_TMPDIR/states"
mkdir -p "$GITHUB/acme" "$CLONES" "$WT_ROOT" "$TEST_TMPDIR/bin"
export WORKTREE_RETIRED_CLONES_ROOT="$GHQ" STATES
export GIT_CONFIG_GLOBAL="$TEST_TMPDIR/gitconfig"
git config --global user.email t@t.t
git config --global user.name t
git config --global commit.gpgsign false
git config --global init.defaultBranch main
git config --global url."file://$GITHUB/".insteadOf https://github.com/

cat >"$TEST_TMPDIR/bin/gh" <<'EOF'
#!/usr/bin/env python3
import json, os, re, sys

mode = os.environ.get("GH_MODE", "")
if mode == "down":
    sys.exit(1)
with open(os.environ["STATES"], encoding="utf-8") as lines:
    states = {line.split()[0]: line.split()[1:] for line in lines}
data, errors = {}, []
for alias, owner, name in re.findall(r'(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"\)', " ".join(sys.argv)):
    state = states.get(f"{owner}/{name}")
    data[alias] = state and {
        "nameWithOwner": state[1],
        "isArchived": state[0] == "archived",
        "viewerCanAdminister": len(state) < 3,
    }
    if not state:
        errors.append({"type": "NOT_FOUND", "path": [alias]})
if mode == "short":
    data.popitem()
if mode == "null":
    data[min(data)] = None
if mode == "limited":
    data[min(data)] = None
    errors.append({"type": "RATE_LIMITED", "path": [min(data)]})
print(json.dumps({"data": data, "errors": errors}))
sys.exit(1 if errors else 0)
EOF
chmod +x "$TEST_TMPDIR/bin/gh"

cat >"$TEST_TMPDIR/bin/mv" <<EOF
#!/usr/bin/env bash
[[ "\${!#}" != */.retired-late-worktree ]] ||
  git -C "$CLONES/late-worktree" worktree add -q --detach "$TEST_TMPDIR/late-wt"
$(type -P mv) "\$@" || exit
case "\${!#}" in
  */.retired-late) printf 'late\n' >"\${!#}/late.txt" ;;
  */.retired-late-session) printf '{"cwd":"%s"}\n' "$CLONES/late-session" >"$CFG/projects/-proj/late.jsonl" ;;
  */.retired-late-commit) git -C "\${!#}" commit -q --allow-empty -m late ;;
esac
EOF
chmod +x "$TEST_TMPDIR/bin/mv"
export PATH="$TEST_TMPDIR/bin:$PATH"

state() { printf 'acme/%s\n' "$*" >>"$STATES"; }

clone() {
  local name="$1" remote="${2:-$1}" work="$TEST_TMPDIR/seed"
  if [[ ! -d "$GITHUB/acme/$remote.git" ]]; then
    rm -rf "$work"
    git init -q "$work"
    printf 'node_modules/\n.env\n' >"$work/.gitignore"
    printf 'seed\n' >"$work/file.txt"
    git -C "$work" add .
    git -C "$work" commit -qm seed
    git clone -q --bare "$work" "$GITHUB/acme/$remote.git"
  fi
  git clone -q "https://github.com/acme/$remote" "$CLONES/$name" 2>/dev/null || exit 2
}

archived() {
  clone "$1"
  state "$1 archived acme/$1"
}

commit() { git -C "$CLONES/$1" commit -q --allow-empty -m "$2"; }

run() { reap_out --root "$WT_ROOT"; }

line_for() { grep -E " $CLONES/$2( |$)" <<<"$1"; }

assert_kept() {
  local name="$1" reason="$2" detail="${3:-}"
  assert_dir_exists "$name stays" "$CLONES/$name/.git"
  assert_contains "$name is reported as $reason" "$(line_for "$OUT" "$name")" "skip $reason"
  assert_contains "$name names what blocks and the fix" "$(line_for "$OUT" "$name")" "($detail"
  assert_contains "$name names the fix" "$(line_for "$OUT" "$name")" "Fix: "
}

archived plain
archived regenerable
mkdir -p "$CLONES/regenerable/node_modules/x" "$CLONES/regenerable/.claude"
printf 'x\n' >"$CLONES/regenerable/node_modules/x/index.js"
printf '.claude/\n' >"$CLONES/regenerable/.git/info/exclude"
printf '{}\n' >"$CLONES/regenerable/.claude/settings.local.json"
archived behind
git clone -q "$GITHUB/acme/behind.git" "$TEST_TMPDIR/other"
git -C "$TEST_TMPDIR/other" commit -q --allow-empty -m newer
git -C "$TEST_TMPDIR/other" push -q origin main
archived pull-request
git -C "$CLONES/pull-request" checkout -q -b topic
commit pull-request squashed
git -C "$CLONES/pull-request" push -q origin HEAD:refs/pull/7/head
archived tagged
git -C "$CLONES/tagged" checkout -q --detach
commit tagged release
git -C "$CLONES/tagged" tag v1
git -C "$CLONES/tagged" tag -a -m two v2
git -C "$CLONES/tagged" push -q origin v1 v2
archived remote-refs
commit remote-refs dropped
git -C "$CLONES/remote-refs" update-ref refs/remotes/origin/old HEAD
git -C "$CLONES/remote-refs" update-ref refs/prefetch/remotes/origin/old HEAD
git -C "$CLONES/remote-refs" reset -q --hard HEAD~
archived fork-ref
commit fork-ref own
git -C "$CLONES/fork-ref" update-ref refs/remotes/fork/topic HEAD
git -C "$CLONES/fork-ref" reset -q --hard HEAD~
archived archived-folder
mkdir "$CLONES/archived-folder/.work"
printf '.work/\n' >"$CLONES/archived-folder/.git/info/exclude"
printf 'note\n' >"$CLONES/archived-folder/.work/note.md"

archived changed
printf 'edit\n' >>"$CLONES/changed/file.txt"
archived staged
printf 'edit\n' >>"$CLONES/staged/file.txt"
git -C "$CLONES/staged" add file.txt
printf 'seed\n' >"$CLONES/staged/file.txt"
archived untracked
printf 'new\n' >"$CLONES/untracked/new.txt"
git -C "$CLONES/untracked" config status.showUntrackedFiles no
archived env-file
printf 'TOKEN=do-not-print\n' >"$CLONES/env-file/.env"
archived hidden
git -C "$CLONES/hidden" update-index --assume-unchanged file.txt
printf 'edit\n' >>"$CLONES/hidden/file.txt"
archived skipped
git -C "$CLONES/skipped" update-index --skip-worktree file.txt
printf 'edit\n' >>"$CLONES/skipped/file.txt"
archived stashed
printf 'edit\n' >>"$CLONES/stashed/file.txt"
git -C "$CLONES/stashed" stash -q
archived branch
git -C "$CLONES/branch" checkout -q -b work
commit branch own
git -C "$CLONES/branch" checkout -q main
archived tag
git -C "$CLONES/tag" checkout -q --detach
commit tag own
git -C "$CLONES/tag" tag -a -m mine mine
git -C "$CLONES/tag" checkout -q main
archived note-tag
git -C "$CLONES/note-tag" tag -a -m note note
archived blob-tag
git -C "$CLONES/blob-tag" tag blob "$(printf 'own\n' | git -C "$CLONES/blob-tag" hash-object -w --stdin)"
archived detached
git -C "$CLONES/detached" checkout -q --detach
commit detached own
archived recovery
commit recovery own
git -C "$CLONES/recovery" update-ref refs/reaped/gone/20260101T000000Z/own HEAD
git -C "$CLONES/recovery" reset -q --hard HEAD~
archived linked
git -C "$CLONES/linked" worktree add -q "$TEST_TMPDIR/linked-wt" -b linked
archived used
mkdir -p "$PROC_OK/9998/fd" "$PROC_OK/9997/fd"
ln -s "$CLONES/used" "$PROC_OK/9998/cwd"
archived merging
git -C "$CLONES/merging" rev-parse HEAD >"$CLONES/merging/.git/MERGE_HEAD"
archived submodules
mkdir -p "$CLONES/submodules/.git/modules/sub"
archived unreachable
rm -rf "$GITHUB/acme/unreachable.git"
ARCHIVES="$XDG_STATE_HOME/worktree-reap/reaped/$(tr -c 'A-Za-z0-9._\n-' - <<<"${CLONES#/}")"
archived reaped
mkdir -p "$ARCHIVES-reaped" "$ARCHIVES-old-name"
printf 'archive\n' | tee "$ARCHIVES-reaped/a.tar.gz" >"$ARCHIVES-old-name/a.tar.gz"
archived late
archived late-commit
archived late-worktree
archived late-session

clone old-with-new new
clone new
state "old-with-new active acme/new"
state "new active acme/new"
clone old-name renamed-before
mv "$GITHUB/acme/renamed-before.git" "$GITHUB/acme/new-name.git"
git -C "$CLONES/old-name" remote set-url origin git@github.com:acme/old-name.git
printf 'edit\n' >>"$CLONES/old-name/file.txt"
state "old-name active acme/new-name"
state "new-name active acme/new-name"
clone old-dirty new
git -C "$CLONES/old-dirty" remote set-url origin https://github.com/acme/old-dirty
printf 'edit\n' >>"$CLONES/old-dirty/file.txt"
state "old-dirty active acme/new"
clone old-used
ln -s "$CLONES/old-used" "$PROC_OK/9997/cwd"
state "old-used active acme/new-used"
clone old-linked
git -C "$CLONES/old-linked" worktree add -q "$TEST_TMPDIR/old-linked-wt" -b linked
state "old-linked active acme/new-linked"
clone old-archives
mkdir "$ARCHIVES-old-archives" "$ARCHIVES-new-archives"
state "old-archives active acme/new-archives"
clone old-taken
mkdir "$CLONES/taken"
state "old-taken active acme/taken"
clone current
git -C "$CLONES/current" remote set-url origin ssh://git@github.com/acme/former
state "current active acme/current"
state "former active acme/current"

clone gone
clone active
state "active active acme/active"
clone foreign
state "foreign archived acme/foreign not-administered"
clone second-copy active
clone elsewhere
git -C "$CLONES/elsewhere" remote set-url origin https://example.com/acme/elsewhere

snapshot() {
  find "$CLONES" -mindepth 1 -maxdepth 1 | sort
  find "$CLONES" -path '*/.git/refs/*' -type f -exec cksum {} + | sort
  cat "$CLONES"/*/.git/config | cksum
}
before="$(snapshot)"

for mode in down short null limited; do
  OUT="$(GH_MODE="$mode" run)"
  assert_contains "GitHub answer '$mode': reported" "$OUT" "GitHub did not answer completely"
  assert_not_contains "GitHub answer '$mode': no clone is judged" "$OUT" "retired clones: checked"
  assert_eq "GitHub answer '$mode': nothing changes" "$before" "$(snapshot)"
done

OUT="$(reap_out --root "$TEST_TMPDIR/no-root" --dry-run)"
assert_eq "dry run: nothing changes" "$before" "$(snapshot)"
assert_contains "dry run: names an archived clone" "$OUT" "would remove clone $CLONES/plain (archived on GitHub"
assert_contains "dry run: names a renamed clone" "$OUT" "would rename clone $CLONES/old-name to $CLONES/new-name"
assert_contains "dry run: names an origin to correct" "$OUT" "would point origin of $CLONES/current at acme/current"
assert_contains "dry run: gives the reason for a kept clone" "$(line_for "$OUT" branch)" "skip unpublished"

OUT="$(WORKTREE_ARCHIVED_REGENERABLE=.work run)"
for name in plain regenerable behind pull-request tagged remote-refs; do
  assert_dir_absent "archived: $name is removed" "$CLONES/$name"
done
assert_contains "archived: the removal is reported" "$OUT" "removed clone $CLONES/plain (archived on GitHub"
assert_kept changed changed
assert_kept staged changed
assert_kept untracked untracked new.txt
assert_kept env-file ignored-file .env
assert_kept archived-folder ignored-file .work/note.md
assert_not_contains "env-file: the content is not printed" "$OUT" do-not-print
assert_kept hidden hidden-changes file.txt
assert_kept skipped hidden-changes file.txt
assert_kept stashed stashed
assert_kept branch unpublished refs/heads/work
assert_kept tag unpublished refs/tags/mine
assert_kept note-tag unpublished refs/tags/note
assert_kept blob-tag unpublished refs/tags/blob
assert_kept detached unpublished HEAD
assert_kept recovery unpublished refs/reaped/gone
assert_kept fork-ref unpublished refs/remotes/fork/topic
assert_kept linked linked-worktree
assert_kept used process-entered
assert_kept merging operation-in-progress
assert_kept reaped recovery-archive
assert_file_exists "reaped: the recovery archive stays" "$ARCHIVES-reaped/a.tar.gz"
assert_kept submodules submodules-initialized
assert_kept unreachable github-fetch-failed
assert_kept late untracked "it changed during the check"
assert_kept late-commit changed "it changed during the check"
assert_kept late-session process-entered "it changed during the check"
assert_kept late-worktree linked-worktree "it changed during the check"
assert_eq "late-worktree: the new worktree still works" "$(git -C "$CLONES/late-worktree" rev-parse HEAD)" \
  "$(git -C "$TEST_TMPDIR/late-wt" rev-parse HEAD)"
assert_file_exists "late: the late file is still there" "$CLONES/late/late.txt"

assert_dir_absent "renamed: the old clone goes when the new one exists" "$CLONES/old-with-new"
assert_dir_exists "renamed: the new clone stays" "$CLONES/new/.git"
assert_dir_absent "renamed: the old folder name is gone" "$CLONES/old-name"
assert_eq "renamed: origin has the new name" "git@github.com:acme/new-name.git" \
  "$(git -C "$CLONES/new-name" config remote.origin.url)"
assert_contains "renamed: uncommitted work moves along" "$(cat "$CLONES/new-name/file.txt")" edit
assert_file_exists "renamed: the recovery archives follow the new name" "$ARCHIVES-new-name/a.tar.gz"
assert_kept old-dirty changed
assert_kept old-used process-entered
assert_kept old-linked linked-worktree
assert_kept old-archives archive-taken "$ARCHIVES-new-archives"
assert_kept old-taken target-taken "$CLONES/taken"
assert_eq "renamed: a folder with the new name gets the new origin" "ssh://git@github.com/acme/current" \
  "$(git -C "$CLONES/current" config remote.origin.url)"

assert_kept gone not-found
assert_kept foreign not-administered
assert_kept second-copy other-origin "origin is acme/active"
assert_kept elsewhere other-origin
assert_dir_exists "active: the clone stays" "$CLONES/active/.git"
assert_eq "active: the clone is not reported" "" "$(line_for "$OUT" active)"
assert_contains "a folder without a clone is reported" "$(line_for "$OUT" taken)" "skip not-a-clone"

mv "$CLONES/active" "$CLONES/.retired-active"
mkdir -p "$CLONES/.deleting-retired-half/left"
OUT="$(run)"
assert_dir_exists "interrupted: a folder that still has .git goes back" "$CLONES/active/.git"
assert_dir_absent "interrupted: an approved removal is finished" "$CLONES/.deleting-retired-half"

OUT="$(WORKTREE_RETIRED_CLONES_ROOT='' run)"
assert_not_contains "without the root nothing is checked" "$OUT" "retired clones"

((FAILED == 0))
