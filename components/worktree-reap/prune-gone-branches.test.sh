#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG

# shellcheck source=worktree-reap-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/worktree-reap-test-fixtures.sh"

PRUNE="$SCRIPT_DIR/prune-gone-branches.sh"

branch_sha() {
  git -C "$1" rev-parse -q --verify "refs/heads/$2" 2>/dev/null || true
}

make_gone_branch() {
  local repo="$1" origin="$2" branch="$3"
  git -C "$repo" push -q -u origin "refs/heads/$branch:refs/heads/$branch" >/dev/null 2>&1
  git -C "$origin" branch -D "$branch" >/dev/null 2>&1
  git -C "$repo" fetch --prune -q origin >/dev/null 2>&1
}

write_gh_stub() {
  local stub="$1" list_json="$2" branch_json="$3" counter="$4" mode="${5:-ok}" args_log="${6:-}"
  cat >"$stub" <<EOF
#!/usr/bin/env bash
set -uo pipefail
printf 'call\n' >>"$counter"
args_log="$args_log"
mode="$mode"
if [[ "\$mode" == "error" ]]; then
  echo "GraphQL: simulated API error" >&2
  exit 1
fi
if [[ "\$mode" == "rate-limit" ]]; then
  echo "GraphQL: API rate limit exceeded" >&2
  exit 1
fi
jq_expr=""
query=""
owner_arg=""
name_arg=""
hostname_arg=""
while [[ \$# -gt 0 ]]; do
  case "\$1" in
    --jq) jq_expr="\$2"; shift 2 ;;
    --hostname) hostname_arg="\$2"; shift 2 ;;
    -f | -F)
      case "\$2" in
        query=*) query="\${2#query=}" ;;
        owner=*) owner_arg="\${2#owner=}" ;;
        name=*) name_arg="\${2#name=}" ;;
        *) ;;
      esac
      shift 2
      ;;
    *) shift ;;
  esac
done
if [[ -n "\$args_log" ]]; then
  printf 'host=%s owner=%s name=%s gh_repo=%s gh_host=%s\n' "\$hostname_arg" "\$owner_arg" "\$name_arg" "\${GH_REPO-<unset>}" "\${GH_HOST-<unset>}" >>"\$args_log"
fi
payload="$list_json"
if [[ "\$query" == *'headRefName: \$head'* ]]; then
  payload="$branch_json"
fi
jq -r "\$jq_expr" "\$payload"
EOF
  chmod +x "$stub"
}

IFS=$'\t' read -r REPO_OFF ORIGIN_OFF < <(mkrepo_with_origin) || exit 2

git -C "$REPO_OFF" checkout -q -b feat/ancestor origin/main
commit_at "$REPO_OFF" "ancestor.txt" "ancestor" "ancestor commit" "$OLD_TS"
ANCESTOR_TIP="$(git -C "$REPO_OFF" rev-parse HEAD)"
git -C "$REPO_OFF" checkout -q main
git -C "$REPO_OFF" merge -q --ff-only feat/ancestor
git -C "$REPO_OFF" push -q origin main
make_gone_branch "$REPO_OFF" "$ORIGIN_OFF" feat/ancestor

git -C "$REPO_OFF" checkout -q -b feat/cherry origin/main
commit_at "$REPO_OFF" "cherry.txt" "cherry" "cherry commit" "$OLD_TS"
CHERRY_TIP="$(git -C "$REPO_OFF" rev-parse HEAD)"
git -C "$REPO_OFF" checkout -q main
git -C "$REPO_OFF" cherry-pick "$CHERRY_TIP" >/dev/null 2>&1
commit_at "$REPO_OFF" "advance.txt" "adv" "advance main past cherry" "$OLD_TS"
git -C "$REPO_OFF" push -q origin main
make_gone_branch "$REPO_OFF" "$ORIGIN_OFF" feat/cherry

git -C "$REPO_OFF" checkout -q -b feat/tree-eq origin/main
commit_at "$REPO_OFF" "t1.txt" "v1" "part 1" "$OLD_TS"
commit_at "$REPO_OFF" "t2.txt" "v2" "part 2" "$OLD_TS"
git -C "$REPO_OFF" checkout -q main
git -C "$REPO_OFF" merge -q --squash feat/tree-eq >/dev/null 2>&1
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_OFF" commit -qm "squash tree-eq"
git -C "$REPO_OFF" push -q origin main
make_gone_branch "$REPO_OFF" "$ORIGIN_OFF" feat/tree-eq

git -C "$REPO_OFF" checkout -q -b feat/checked-out origin/main
git -C "$REPO_OFF" checkout -q main
make_gone_branch "$REPO_OFF" "$ORIGIN_OFF" feat/checked-out
WT_CO="$TEST_TMPDIR/wt-checked-out"
git -C "$REPO_OFF" worktree add -q "$WT_CO" feat/checked-out

git -C "$REPO_OFF" checkout -q -b feat/unlanded origin/main
commit_at "$REPO_OFF" "unlanded.txt" "u1" "unlanded work" "$OLD_TS"
UNLANDED_TIP="$(git -C "$REPO_OFF" rev-parse HEAD)"
git -C "$REPO_OFF" checkout -q main
make_gone_branch "$REPO_OFF" "$ORIGIN_OFF" feat/unlanded

GONE_PREFIX=refs/reaped/gone/20231117T221320Z
EXPIRED=refs/reaped/gone/20231115T221319Z/old
BOUNDARY=refs/reaped/gone/20231115T221320Z/boundary
git -C "$REPO_OFF" update-ref "$EXPIRED" "$ANCESTOR_TIP"
git -C "$REPO_OFF" update-ref "$BOUNDARY" "$CHERRY_TIP"
BEFORE_DRY="$(git -C "$REPO_OFF" for-each-ref refs/reaped/)"
WORKTREE_RECOVERY_REF_DAYS=invalid bash "$PRUNE" --repo-dir "$REPO_OFF" --dry-run >/dev/null 2>&1
assert_exit "pruner rejects invalid retention" 2 "$?"
WORKTREE_REAP_NOW=invalid bash "$PRUNE" --repo-dir "$REPO_OFF" --dry-run >/dev/null 2>&1
assert_exit "pruner rejects invalid clock" 2 "$?"
WORKTREE_REAP_NOW=253402300800 bash "$PRUNE" --repo-dir "$REPO_OFF" --dry-run >/dev/null 2>&1
assert_exit "pruner refuses the first five-digit year" 2 "$?"
prune_offline() {
  WORKTREE_REAP_NOW="$NOW_TS" WORKTREE_RECOVERY_REF_DAYS=2 bash "$PRUNE" --repo-dir "$REPO_OFF" "$@" 2>&1
}
DRY_OUT="$(prune_offline --dry-run)"
DRY_RC=$?
assert_eq "dry-run neither creates nor expires recovery refs" "$BEFORE_DRY" "$(git -C "$REPO_OFF" for-each-ref refs/reaped/)"
assert_exit "dry-run exits 0" 0 "$DRY_RC"
assert_contains "dry-run reports ancestor would_delete" "$DRY_OUT" "would_delete repo=$REPO_OFF branch=feat/ancestor tip=$ANCESTOR_TIP method=ancestor"
assert_contains "dry-run reports patch-id would_delete" "$DRY_OUT" "would_delete repo=$REPO_OFF branch=feat/cherry tip=$CHERRY_TIP method=patch-id"
assert_contains "dry-run reports tree-equal would_delete" "$DRY_OUT" "would_delete repo=$REPO_OFF branch=feat/tree-eq"
assert_contains "dry-run reports tree-equal method" "$DRY_OUT" "method=tree-equal"
assert_contains "dry-run keeps unlanded branch" "$DRY_OUT" "keep repo=$REPO_OFF branch=feat/unlanded tip=$UNLANDED_TIP reason=unproven-offline"
assert_not_contains "dry-run skips checked-out worktree branch" "$DRY_OUT" "branch=feat/checked-out"
assert_contains "dry-run totals zero deleted and zero gh calls" "$DRY_OUT" "totals deleted=0 would_delete=3 kept=1 failed=0 gh_calls=0"
assert_eq "dry-run does not mutate feat/ancestor" "$ANCESTOR_TIP" "$(branch_sha "$REPO_OFF" feat/ancestor)"
assert_eq "dry-run does not mutate feat/cherry" "$CHERRY_TIP" "$(branch_sha "$REPO_OFF" feat/cherry)"

git_stub "$TEST_TMPDIR/before-delete" <<EOF
*" update-ref --no-deref -d refs/heads/feat/cherry "*)
  "$(command -v git)" -C "$REPO_OFF" rev-parse --verify -q "$GONE_PREFIX/feat/cherry" >"$TEST_TMPDIR/before-tip"
  exec "$(command -v git)" "\$@" ;;
EOF
LIVE_OUT="$(PATH="$TEST_TMPDIR/before-delete:$PATH" prune_offline)"
LIVE_RC=$?
assert_eq "patch-id tip is recoverable before branch deletion" "$CHERRY_TIP" "$(cat "$TEST_TMPDIR/before-tip")"
assert_eq "recovery ref keeps the exact original commit" "$CHERRY_TIP" "$(git -C "$REPO_OFF" rev-parse -q --verify "$GONE_PREFIX/feat/cherry")"
assert_contains "delete logs the recovery ref" "$LIVE_OUT" "method=patch-id recovery_ref=$GONE_PREFIX/feat/cherry"
assert_eq "only gone refs strictly older than the configured retention expire" "$BOUNDARY" \
  "$(git -C "$REPO_OFF" for-each-ref --format='%(refname)' "$EXPIRED" "$BOUNDARY")"
assert_exit "offline live run exits 0" 0 "$LIVE_RC"
assert_contains "offline live deletes ancestor" "$LIVE_OUT" "delete repo=$REPO_OFF branch=feat/ancestor tip=$ANCESTOR_TIP method=ancestor"
assert_contains "offline live deletes patch-id" "$LIVE_OUT" "delete repo=$REPO_OFF branch=feat/cherry tip=$CHERRY_TIP method=patch-id"
assert_contains "offline live deletes tree-equal" "$LIVE_OUT" "branch=feat/tree-eq"
assert_contains "offline live totals" "$LIVE_OUT" "totals deleted=3 would_delete=0 kept=1 failed=0 gh_calls=0"
assert_eq "feat/ancestor deleted" "" "$(branch_sha "$REPO_OFF" feat/ancestor)"
assert_eq "feat/ancestor branch config section removed" "" \
  "$(git -C "$REPO_OFF" config --get-regexp '^branch\.feat/ancestor\.' 2>/dev/null || true)"
assert_eq "feat/cherry deleted" "" "$(branch_sha "$REPO_OFF" feat/cherry)"
assert_eq "feat/cherry branch config section removed" "" \
  "$(git -C "$REPO_OFF" config --get-regexp '^branch\.feat/cherry\.' 2>/dev/null || true)"
assert_eq "feat/tree-eq deleted" "" "$(branch_sha "$REPO_OFF" feat/tree-eq)"
assert_eq "feat/checked-out preserved" "$(git -C "$WT_CO" rev-parse HEAD)" "$(branch_sha "$REPO_OFF" feat/checked-out)"
assert_eq "feat/unlanded preserved" "$UNLANDED_TIP" "$(branch_sha "$REPO_OFF" feat/unlanded)"

IFS=$'\t' read -r REPO_FAIL ORIGIN_FAIL < <(mkrepo_with_origin) || exit 2
FAIL_TIP="$(git -C "$REPO_FAIL" rev-parse HEAD)"
for name in blocked lost; do
  git -C "$REPO_FAIL" branch "$name"
  make_gone_branch "$REPO_FAIL" "$ORIGIN_FAIL" "$name"
done
git -C "$REPO_FAIL" symbolic-ref "$GONE_PREFIX/blocked" refs/heads/main
git_stub "$TEST_TMPDIR/lost-ref" <<EOF
*" update-ref --no-deref $GONE_PREFIX/lost "*)
  "$(command -v git)" "\$@" && exec "$(command -v git)" -C "$REPO_FAIL" update-ref -d "$GONE_PREFIX/lost" ;;
EOF
FAIL_OUT="$(PATH="$TEST_TMPDIR/lost-ref:$PATH" WORKTREE_REAP_NOW="$NOW_TS" bash "$PRUNE" --repo-dir "$REPO_FAIL" 2>&1)"
assert_exit "recovery write and verification failures fail the run" 1 "$?"
for name in blocked lost; do
  assert_eq "$name recovery keeps the original branch" "$FAIL_TIP" "$(branch_sha "$REPO_FAIL" "$name")"
  assert_contains "$name recovery reports its reason" "$FAIL_OUT" \
    "failed repo=$REPO_FAIL branch=$name tip=$FAIL_TIP method=ancestor reason=recovery-ref-failed"
done
assert_eq "recovery refuses a symbolic destination" refs/heads/main "$(git -C "$REPO_FAIL" symbolic-ref -q "$GONE_PREFIX/blocked")"
assert_contains "both failures count in the repo summary" "$FAIL_OUT" "repo_summary repo=$REPO_FAIL base=refs/remotes/origin/main deleted=0 would_delete=0 kept=0 failed=2"
assert_contains "both failures count in totals" "$FAIL_OUT" "totals deleted=0 would_delete=0 kept=0 failed=2"

IFS=$'\t' read -r REPO_DEF ORIGIN_DEF < <(mkrepo_with_origin) || exit 2
git -C "$REPO_DEF" checkout -q -b trunk origin/main
git -C "$REPO_DEF" push -q -u origin trunk
git -C "$ORIGIN_DEF" symbolic-ref HEAD refs/heads/trunk
git -C "$REPO_DEF" remote set-head origin trunk
git -C "$REPO_DEF" checkout -q -b master origin/trunk
git -C "$REPO_DEF" push -q -u origin master
git -C "$REPO_DEF" checkout -q -b helper origin/trunk
git -C "$ORIGIN_DEF" branch -D master >/dev/null 2>&1
git -C "$ORIGIN_DEF" branch -D main >/dev/null 2>&1
git -C "$REPO_DEF" fetch --prune -q origin
git -C "$REPO_DEF" config branch.trunk.remote origin
git -C "$REPO_DEF" config branch.trunk.merge refs/heads/missing-trunk
DEF_OUT="$(bash "$PRUNE" --repo-dir "$REPO_DEF" 2>&1)"
assert_exit "default branch protection run exits 0" 0 "$?"
assert_contains "protected branches produce zero deletions" "$DEF_OUT" "totals deleted=0 would_delete=0 kept=0 failed=0 gh_calls=0"
assert_eq "main preserved" "$(git -C "$REPO_DEF" rev-parse main)" "$(branch_sha "$REPO_DEF" main)"
assert_eq "master preserved" "$(git -C "$REPO_DEF" rev-parse master)" "$(branch_sha "$REPO_DEF" master)"
assert_eq "resolved default branch trunk preserved" "$(git -C "$REPO_DEF" rev-parse trunk)" "$(branch_sha "$REPO_DEF" trunk)"

IFS=$'\t' read -r REPO_PR ORIGIN_PR < <(mkrepo_with_origin) || exit 2

git -C "$REPO_PR" checkout -q -b feat/squash-head origin/main
commit_at "$REPO_PR" "sh1.txt" "1" "sh1" "$OLD_TS"
commit_at "$REPO_PR" "sh2.txt" "2" "sh2" "$OLD_TS"
SH_TIP="$(git -C "$REPO_PR" rev-parse HEAD)"
git -C "$REPO_PR" checkout -q main
git -C "$REPO_PR" merge -q --squash feat/squash-head >/dev/null 2>&1
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_PR" commit -qm "squash feat/squash-head"
commit_at "$REPO_PR" "later1.txt" "l1" "later on main" "$OLD_TS"
git -C "$REPO_PR" push -q origin main
make_gone_branch "$REPO_PR" "$ORIGIN_PR" feat/squash-head

git -C "$REPO_PR" checkout -q -b feat/squash-commits origin/main
commit_at "$REPO_PR" "sc1.txt" "1" "sc1" "$OLD_TS"
SC_C1="$(git -C "$REPO_PR" rev-parse HEAD)"
commit_at "$REPO_PR" "sc2.txt" "2" "sc2" "$OLD_TS"
SC_C2="$(git -C "$REPO_PR" rev-parse HEAD)"
git -C "$REPO_PR" checkout -q main
make_gone_branch "$REPO_PR" "$ORIGIN_PR" feat/squash-commits

git -C "$REPO_PR" checkout -q -b feat/closed-pr origin/main
commit_at "$REPO_PR" "cl1.txt" "1" "cl1" "$OLD_TS"
commit_at "$REPO_PR" "cl2.txt" "2" "cl2" "$OLD_TS"
CL_TIP="$(git -C "$REPO_PR" rev-parse HEAD)"
git -C "$REPO_PR" checkout -q main
make_gone_branch "$REPO_PR" "$ORIGIN_PR" feat/closed-pr

git -C "$REPO_PR" checkout -q -b feat/reused origin/main
commit_at "$REPO_PR" "ru1.txt" "1" "ru1" "$OLD_TS"
RU_OLD="$(git -C "$REPO_PR" rev-parse HEAD)"
commit_at "$REPO_PR" "ru2.txt" "2" "ru2 new unmerged" "$OLD_TS"
RU_NEW="$(git -C "$REPO_PR" rev-parse HEAD)"
git -C "$REPO_PR" checkout -q main
make_gone_branch "$REPO_PR" "$ORIGIN_PR" feat/reused
git -C "$REPO_PR" remote set-url origin "https://github.com/test-owner/test-repo.git"

LIST_JSON="$TEST_TMPDIR/pr-list.json"
BRANCH_JSON="$TEST_TMPDIR/pr-branch.json"
GH_COUNTER="$TEST_TMPDIR/gh-calls.log"
GH_STUB="$TEST_TMPDIR/gh-stub.sh"

cat >"$LIST_JSON" <<EOF
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/squash-head",
            "headRefOid": "$SH_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          },
          {
            "state": "MERGED",
            "headRefName": "feat/squash-commits",
            "headRefOid": "0000000000000000000000000000000000000001",
            "baseRefName": "main",
            "commits": {
              "nodes": [
                { "commit": { "oid": "$SC_C1" } },
                { "commit": { "oid": "$SC_C2" } }
              ]
            }
          },
          {
            "state": "CLOSED",
            "headRefName": "feat/closed-pr",
            "headRefOid": "$CL_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [{ "commit": { "oid": "$CL_TIP" } }] }
          },
          {
            "state": "MERGED",
            "headRefName": "feat/reused",
            "headRefOid": "$RU_OLD",
            "baseRefName": "main",
            "commits": { "nodes": [{ "commit": { "oid": "$RU_OLD" } }] }
          }
        ]
      }
    }
  }
}
EOF
printf '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}}\n' >"$BRANCH_JSON"

: >"$GH_COUNTER"
write_gh_stub "$GH_STUB" "$LIST_JSON" "$BRANCH_JSON" "$GH_COUNTER" "rate-limit"
RL_OUT="$(GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_PR" --merged-pr-proof 2>&1)"
assert_exit "rate-limited GraphQL fails closed with exit 0 and keeps all branches" 0 "$?"
assert_contains "rate-limited run keeps squash-head" "$RL_OUT" "keep repo=$REPO_PR branch=feat/squash-head"
assert_contains "rate-limited totals zero deleted" "$RL_OUT" "totals deleted=0 would_delete=0 kept=4 failed=0 gh_calls=1"
assert_eq "rate-limited keeps feat/squash-head" "$SH_TIP" "$(branch_sha "$REPO_PR" feat/squash-head)"

: >"$GH_COUNTER"
write_gh_stub "$GH_STUB" "$LIST_JSON" "$BRANCH_JSON" "$GH_COUNTER" "ok"
PR_OUT="$(GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_PR" --merged-pr-proof 2>&1)"
assert_exit "merged-pr-proof run exits 0" 0 "$?"
assert_contains "squash-head deleted via merged-pr" "$PR_OUT" "delete repo=$REPO_PR branch=feat/squash-head tip=$SH_TIP method=merged-pr"
assert_contains "squash-commits deleted via merged-pr" "$PR_OUT" "delete repo=$REPO_PR branch=feat/squash-commits tip=$SC_C2 method=merged-pr"
assert_contains "closed-pr kept" "$PR_OUT" "keep repo=$REPO_PR branch=feat/closed-pr tip=$CL_TIP reason=no-merged-pr-for-branch"
assert_contains "reused branch kept" "$PR_OUT" "keep repo=$REPO_PR branch=feat/reused tip=$RU_NEW reason=local-commits-not-in-merged-pr"
assert_contains "single GraphQL listing call per repo" "$PR_OUT" "totals deleted=2 would_delete=0 kept=2 failed=0 gh_calls=1"
assert_eq "feat/squash-head removed" "" "$(branch_sha "$REPO_PR" feat/squash-head)"
assert_eq "feat/squash-commits removed" "" "$(branch_sha "$REPO_PR" feat/squash-commits)"
assert_eq "feat/closed-pr preserved" "$CL_TIP" "$(branch_sha "$REPO_PR" feat/closed-pr)"
assert_eq "feat/reused preserved" "$RU_NEW" "$(branch_sha "$REPO_PR" feat/reused)"
assert_eq "gh stub invoked exactly once for repo" "1" "$(wc -l <"$GH_COUNTER" | tr -d '[:space:]')"

IFS=$'\t' read -r REPO_CAP ORIGIN_CAP < <(mkrepo_with_origin) || exit 2
git -C "$REPO_CAP" checkout -q -b feat/older-pr origin/main
commit_at "$REPO_CAP" "old1.txt" "1" "old1" "$OLD_TS"
commit_at "$REPO_CAP" "old2.txt" "2" "old2" "$OLD_TS"
CAP_TIP="$(git -C "$REPO_CAP" rev-parse HEAD)"
git -C "$REPO_CAP" checkout -q main
make_gone_branch "$REPO_CAP" "$ORIGIN_CAP" feat/older-pr
git -C "$REPO_CAP" remote set-url origin "git@github.com:cap-owner/cap-repo.git"

CAP_LIST="$TEST_TMPDIR/cap-list.json"
CAP_BRANCH="$TEST_TMPDIR/cap-branch.json"
cat >"$CAP_LIST" <<'EOF'
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": true, "endCursor": "c1" },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/unrelated",
            "headRefOid": "1111111111111111111111111111111111111111",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          }
        ]
      }
    }
  }
}
EOF
cat >"$CAP_BRANCH" <<EOF
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/older-pr",
            "headRefOid": "$CAP_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          }
        ]
      }
    }
  }
}
EOF
: >"$GH_COUNTER"
write_gh_stub "$GH_STUB" "$CAP_LIST" "$CAP_BRANCH" "$GH_COUNTER" "ok"
CAP_OUT="$(GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_CAP" --merged-pr-proof --merged-pr-limit 1 2>&1)"
assert_exit "capped listing targeted lookup exits 0" 0 "$?"
assert_contains "capped listing deletes via targeted branch lookup" "$CAP_OUT" "delete repo=$REPO_CAP branch=feat/older-pr tip=$CAP_TIP method=merged-pr"
assert_contains "capped listing uses 2 gh calls" "$CAP_OUT" "gh_calls=2"
assert_eq "feat/older-pr removed" "" "$(branch_sha "$REPO_CAP" feat/older-pr)"

IFS=$'\t' read -r REPO_CAS ORIGIN_CAS < <(mkrepo_with_origin) || exit 2
git -C "$REPO_CAS" checkout -q -b feat/race origin/main
OLD_RACE_TIP="$(git -C "$REPO_CAS" rev-parse HEAD)"
git -C "$REPO_CAS" checkout -q main
make_gone_branch "$REPO_CAS" "$ORIGIN_CAS" feat/race

RACE_WT="$TEST_TMPDIR/race-wt"
git -C "$REPO_CAS" worktree add -q --detach "$RACE_WT" "$OLD_RACE_TIP"
commit_at "$RACE_WT" "race.txt" "raced" "concurrent commit" "$NOW_TS"
NEW_RACE_TIP="$(git -C "$RACE_WT" rev-parse HEAD)"
git -C "$REPO_CAS" worktree remove -f "$RACE_WT"

REAL_GIT="$(command -v git)"
CAS_BIN="$TEST_TMPDIR/cas-git-bin"
mkdir -p "$CAS_BIN"
cat >"$CAS_BIN/git" <<EOF
#!/usr/bin/env bash
if [[ " \$* " == *" update-ref --no-deref -d refs/heads/feat/race $OLD_RACE_TIP "* ]]; then
  "$REAL_GIT" -C "$REPO_CAS" update-ref refs/heads/feat/race "$NEW_RACE_TIP" "$OLD_RACE_TIP"
fi
exec "$REAL_GIT" "\$@"
EOF
chmod +x "$CAS_BIN/git"

CAS_RC=0
CAS_OUT="$(PATH="$CAS_BIN:$PATH" bash "$PRUNE" --repo-dir "$REPO_CAS" 2>&1)" || CAS_RC=$?
assert_exit "atomic CAS mismatch exits 1" 1 "$CAS_RC"
assert_contains "atomic CAS reports failed line" "$CAS_OUT" "failed repo=$REPO_CAS branch=feat/race tip=$OLD_RACE_TIP method=ancestor"
assert_contains "atomic CAS totals failed=1 deleted=0" "$CAS_OUT" "totals deleted=0 would_delete=0 kept=0 failed=1 gh_calls=0"
assert_eq "concurrently advanced branch preserved at new tip" "$NEW_RACE_TIP" "$(branch_sha "$REPO_CAS" feat/race)"
assert_eq "failed CAS rolls back recovery" "" "$(git -C "$REPO_CAS" for-each-ref refs/reaped/)"

git_stub "$TEST_TMPDIR/fail-delete" <<EOF
*" update-ref --no-deref -d refs/heads/vanished "*) "$REAL_GIT" "\$@"; exit 1 ;;
*" update-ref --no-deref -d refs/heads/rollback "* | *" update-ref --no-deref -d $GONE_PREFIX/rollback "*) exit 1 ;;
EOF
for name in vanished rollback; do
  IFS=$'\t' read -r repo origin < <(mkrepo_with_origin) || exit 2
  git -C "$repo" branch "$name"
  make_gone_branch "$repo" "$origin" "$name"
  tip="$(branch_sha "$repo" "$name")"
  out="$(PATH="$TEST_TMPDIR/fail-delete:$PATH" WORKTREE_REAP_NOW="$NOW_TS" bash "$PRUNE" --repo-dir "$repo" 2>&1)"
  assert_exit "failed delete of $name exits 1" 1 "$?"
  if [[ "$name" == vanished ]]; then
    assert_eq "the failed delete removed the branch" "" "$(branch_sha "$repo" "$name")"
    reason="branch-missing-after-failure"
  else
    assert_eq "failed rollback leaves the branch intact" "$tip" "$(branch_sha "$repo" "$name")"
    reason="recovery-rollback-failed"
  fi
  assert_contains "failed delete of $name reports the retained ref" "$out" "reason=$reason recovery_ref=$GONE_PREFIX/$name"
  assert_eq "recovery preserves the original tip of $name" "$tip" "$(git -C "$repo" rev-parse -q --verify "$GONE_PREFIX/$name")"
done

DISCOVER_ROOT="$TEST_TMPDIR/discover-root"
mkdir -p "$DISCOVER_ROOT/github.com/org" "$DISCOVER_ROOT/a/b/c/d"
IFS=$'\t' read -r REPO_D3 ORIGIN_D3 < <(mkrepo_with_origin) || exit 2
mv "$REPO_D3" "$DISCOVER_ROOT/github.com/org/repo-d3"
REPO_D3="$DISCOVER_ROOT/github.com/org/repo-d3"
git -C "$REPO_D3" checkout -q -b feat/d3-gone origin/main
git -C "$REPO_D3" checkout -q main
make_gone_branch "$REPO_D3" "$ORIGIN_D3" feat/d3-gone

REPO_NOBASE="$DISCOVER_ROOT/nobase"
mkdir -p "$REPO_NOBASE"
git -C "$REPO_NOBASE" init -q -b main
git -C "$REPO_NOBASE" config user.email t@t.t
git -C "$REPO_NOBASE" config user.name t
git -C "$REPO_NOBASE" config commit.gpgsign false
commit_at "$REPO_NOBASE" "f.txt" "x" "init" "$OLD_TS"
git -C "$REPO_NOBASE" checkout -q -b feat/nobase-gone
git -C "$REPO_NOBASE" checkout -q main
git -C "$REPO_NOBASE" config branch.feat/nobase-gone.remote origin
git -C "$REPO_NOBASE" config branch.feat/nobase-gone.merge refs/heads/feat/nobase-gone

BROKEN="$(mkrepo)" || exit 2
LINKED="$TEST_TMPDIR/excluded-linked"
git -C "$BROKEN" worktree add -q --detach "$LINKED" || exit 2
rm -- "${BROKEN:?}/.git/HEAD" || exit 2
ROOTS_OUT="$(bash "$PRUNE" --exclude-repo-dir "$BROKEN" --repo-dir "$LINKED" --roots "$DISCOVER_ROOT" 2>&1)"
assert_exit "roots discovery with an unreadable excluded repository exits 0" 0 "$?"
assert_contains "an unreadable exclusion is logged" "$ROOTS_OUT" "skip_repo repo=$BROKEN reason=excluded-unreadable"
assert_not_contains "the linked worktree remains excluded by common directory" "$ROOTS_OUT" "repo=$LINKED "
assert_contains "depth-3 repo branch pruned" "$ROOTS_OUT" "delete repo=$REPO_D3 branch=feat/d3-gone"
assert_contains "no-base repo fails closed" "$ROOTS_OUT" "skip_repo repo=$REPO_NOBASE reason=no-resolvable-base"
assert_eq "depth-3 gone branch removed" "" "$(branch_sha "$REPO_D3" feat/d3-gone)"
assert_eq "no-base gone branch preserved" "$(git -C "$REPO_NOBASE" rev-parse main)" "$(branch_sha "$REPO_NOBASE" feat/nobase-gone)"

IFS=$'\t' read -r REPO_INT ORIGIN_INT < <(mkrepo_with_origin) || exit 2
ROOT_INT="$TEST_TMPDIR/root-int"
mkdir -p "$ROOT_INT"
aged_wt "$REPO_INT" "$ROOT_INT/wt-keep" feat/wt-stranded stranded

git -C "$REPO_INT" checkout -q -b feat/int-merged origin/main
git -C "$REPO_INT" checkout -q main
make_gone_branch "$REPO_INT" "$ORIGIN_INT" feat/int-merged

git -C "$REPO_INT" checkout -q -b feat/int-unlanded origin/main
commit_at "$REPO_INT" "iu.txt" "iu" "unlanded" "$OLD_TS"
INT_UNLANDED_TIP="$(git -C "$REPO_INT" rev-parse HEAD)"
git -C "$REPO_INT" checkout -q main
make_gone_branch "$REPO_INT" "$ORIGIN_INT" feat/int-unlanded

INT_BAD_RC=0
WORKTREE_PRUNE_GONE_BRANCHES=yes reap_out --dry-run --root "$ROOT_INT" >/dev/null 2>&1 || INT_BAD_RC=$?
assert_exit "invalid WORKTREE_PRUNE_GONE_BRANCHES exits 2" 2 "$INT_BAD_RC"

reap_out --root "$ROOT_INT" >/dev/null 2>&1
assert_eq "default WORKTREE_PRUNE_GONE_BRANCHES=0 leaves non-worktree [gone] branch intact" \
  "$(git -C "$REPO_INT" rev-parse origin/main)" "$(branch_sha "$REPO_INT" feat/int-merged)"

INT_DRY="$(WORKTREE_PRUNE_GONE_BRANCHES=1 reap_out --dry-run --root "$ROOT_INT")"
assert_contains "reap integration dry-run reports would_delete" "$INT_DRY" "would_delete repo=$REPO_INT branch=feat/int-merged"
assert_eq "reap integration dry-run does not delete branch" \
  "$(git -C "$REPO_INT" rev-parse origin/main)" "$(branch_sha "$REPO_INT" feat/int-merged)"

INT_LIVE="$(WORKTREE_PRUNE_GONE_BRANCHES=1 reap_out --root "$ROOT_INT")"
assert_contains "reap integration live deletes merged [gone] branch" "$INT_LIVE" "delete repo=$REPO_INT branch=feat/int-merged"
assert_contains "reap integration live keeps unlanded [gone] branch" "$INT_LIVE" "keep repo=$REPO_INT branch=feat/int-unlanded"
assert_eq "reap integration deleted feat/int-merged" "" "$(branch_sha "$REPO_INT" feat/int-merged)"
assert_eq "reap integration preserved feat/int-unlanded" "$INT_UNLANDED_TIP" "$(branch_sha "$REPO_INT" feat/int-unlanded)"

git -C "$REPO_INT" checkout -q -b feat/int-squash origin/main
commit_at "$REPO_INT" "isq1.txt" "1" "isq1" "$OLD_TS"
commit_at "$REPO_INT" "isq2.txt" "2" "isq2" "$OLD_TS"
INT_SQ_TIP="$(git -C "$REPO_INT" rev-parse HEAD)"
git -C "$REPO_INT" checkout -q main
git -C "$REPO_INT" merge -q --squash feat/int-squash >/dev/null 2>&1
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_INT" commit -qm "squash feat/int-squash"
commit_at "$REPO_INT" "isq-later.txt" "later" "later commit" "$OLD_TS"
git -C "$REPO_INT" push -q origin main
make_gone_branch "$REPO_INT" "$ORIGIN_INT" feat/int-squash

INT_PR_JSON="$TEST_TMPDIR/int-pr-list.json"
cat >"$INT_PR_JSON" <<EOF
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/int-squash",
            "headRefOid": "$INT_SQ_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          }
        ]
      }
    }
  }
}
EOF
: >"$GH_COUNTER"
write_gh_stub "$GH_STUB" "$INT_PR_JSON" "$BRANCH_JSON" "$GH_COUNTER" "ok"
git -C "$REPO_INT" config "url.$ORIGIN_INT.insteadOf" "https://github.com/int-owner/int-repo.git"
git -C "$REPO_INT" remote set-url origin "https://github.com/int-owner/int-repo.git"
INT_PR_OUT="$(CLAUDE_CONFIG_DIR="$CFG" HOSTNAME="$HOST_NAME" \
  WORKTREE_REAP_PROC_ROOT="$PROC_OK" WORKTREE_REAP_NOW="$NOW_TS" \
  WORKTREE_PRUNE_GONE_BRANCHES=1 GHX_BIN="$GH_STUB" \
  bash "$REAP" --no-log --root "$ROOT_INT" 2>&1)"
assert_contains "reap integration forwards --merged-pr-proof to prune-gone-branches.sh" \
  "$INT_PR_OUT" "delete repo=$REPO_INT branch=feat/int-squash tip=$INT_SQ_TIP method=merged-pr"
assert_eq "reap integration deleted squash-merged [gone] branch via PR proof" \
  "" "$(branch_sha "$REPO_INT" feat/int-squash)"

IFS=$'\t' read -r REPO_EDGE ORIGIN_EDGE < <(mkrepo_with_origin) || exit 2

git -C "$REPO_EDGE" checkout -q -b feat/merge-side origin/main
commit_at "$REPO_EDGE" "side.txt" "side-content" "side commit" "$OLD_TS"
SIDE_TIP="$(git -C "$REPO_EDGE" rev-parse HEAD)"

git -C "$REPO_EDGE" checkout -q -b feat/merge-unique origin/main
commit_at "$REPO_EDGE" "part.txt" "part-content" "part commit" "$OLD_TS"
PART_TIP="$(git -C "$REPO_EDGE" rev-parse HEAD)"
git -C "$REPO_EDGE" merge -q --no-commit --no-ff feat/merge-side >/dev/null 2>&1
printf 'merge-only-resolution\n' >"$REPO_EDGE/merge-only.txt"
git -C "$REPO_EDGE" add merge-only.txt
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_EDGE" commit -qm "merge with unique content"
MERGE_UNIQUE_TIP="$(git -C "$REPO_EDGE" rev-parse HEAD)"

git -C "$REPO_EDGE" checkout -q main
git -C "$REPO_EDGE" cherry-pick "$SIDE_TIP" "$PART_TIP" >/dev/null 2>&1
git -C "$REPO_EDGE" push -q origin main
make_gone_branch "$REPO_EDGE" "$ORIGIN_EDGE" feat/merge-unique

git -C "$REPO_EDGE" checkout -q -b feat/whitespace-diff origin/main
commit_at "$REPO_EDGE" "indent.txt" "  indented line" "indented version" "$OLD_TS"
WS_TIP="$(git -C "$REPO_EDGE" rev-parse HEAD)"
git -C "$REPO_EDGE" checkout -q main
commit_at "$REPO_EDGE" "indent.txt" "    indented line" "differently indented version" "$OLD_TS"
git -C "$REPO_EDGE" push -q origin main
make_gone_branch "$REPO_EDGE" "$ORIGIN_EDGE" feat/whitespace-diff

git -C "$REPO_EDGE" checkout -q -b release/v1.0 origin/main
TAG_BRANCH_TIP="$(git -C "$REPO_EDGE" rev-parse HEAD)"
git -C "$REPO_EDGE" tag release/v1.0 "$TAG_BRANCH_TIP"
git -C "$REPO_EDGE" checkout -q main
make_gone_branch "$REPO_EDGE" "$ORIGIN_EDGE" release/v1.0

EDGE_OUT="$(bash "$PRUNE" --repo-dir "$REPO_EDGE" 2>&1)"
assert_exit "edge-case run exits 0" 0 "$?"
assert_contains "merge commit with unique content kept" "$EDGE_OUT" \
  "keep repo=$REPO_EDGE branch=feat/merge-unique tip=$MERGE_UNIQUE_TIP reason=unproven-offline"
assert_eq "feat/merge-unique preserved" "$MERGE_UNIQUE_TIP" "$(branch_sha "$REPO_EDGE" feat/merge-unique)"
assert_contains "whitespace-only indentation diff kept" "$EDGE_OUT" \
  "keep repo=$REPO_EDGE branch=feat/whitespace-diff tip=$WS_TIP reason=unproven-offline"
assert_eq "feat/whitespace-diff preserved" "$WS_TIP" "$(branch_sha "$REPO_EDGE" feat/whitespace-diff)"
assert_contains "tag-colliding branch deleted cleanly" "$EDGE_OUT" \
  "delete repo=$REPO_EDGE branch=release/v1.0 tip=$TAG_BRANCH_TIP method=ancestor"
assert_eq "tag-colliding branch removed" "" "$(branch_sha "$REPO_EDGE" release/v1.0)"
assert_eq "colliding tag preserved" "$TAG_BRANCH_TIP" \
  "$(git -C "$REPO_EDGE" rev-parse -q --verify refs/tags/release/v1.0 || true)"

IFS=$'\t' read -r REPO_LOCALBASE ORIGIN_LOCALBASE < <(mkrepo_with_origin) || exit 2
git -C "$REPO_LOCALBASE" checkout -q -b feat/local-base origin/main
commit_at "$REPO_LOCALBASE" "lb.txt" "lb" "local base commit" "$OLD_TS"
LOCALBASE_TIP="$(git -C "$REPO_LOCALBASE" rev-parse HEAD)"
git -C "$REPO_LOCALBASE" checkout -q main
make_gone_branch "$REPO_LOCALBASE" "$ORIGIN_LOCALBASE" feat/local-base

LB_OUT="$(bash "$PRUNE" --repo-dir "$REPO_LOCALBASE" --base feat/local-base 2>&1)"
assert_exit "explicit local --base run exits 0" 0 "$?"
assert_not_contains "explicit local --base is not deleted" "$LB_OUT" "branch=feat/local-base"
assert_eq "explicit local --base branch survives" "$LOCALBASE_TIP" "$(branch_sha "$REPO_LOCALBASE" feat/local-base)"

IFS=$'\t' read -r REPO_HOOK ORIGIN_HOOK < <(mkrepo_with_origin) || exit 2
git -C "$REPO_HOOK" checkout -q -b feat/hook-safe origin/main
git -C "$REPO_HOOK" checkout -q main
make_gone_branch "$REPO_HOOK" "$ORIGIN_HOOK" feat/hook-safe

HOOK_DIR="$TEST_TMPDIR/malicious-hooks"
HOOK_MARKER="$TEST_TMPDIR/hook-ran.marker"
mkdir -p "$HOOK_DIR"
cat >"$HOOK_DIR/reference-transaction" <<EOF
#!/usr/bin/env bash
printf 'ran\n' >"$HOOK_MARKER"
exit 1
EOF
chmod +x "$HOOK_DIR/reference-transaction"
git -C "$REPO_HOOK" config core.hooksPath "$HOOK_DIR"

HOOK_OUT="$(bash "$PRUNE" --repo-dir "$REPO_HOOK" 2>&1)"
assert_exit "standalone prune disables repo hooks and exits 0" 0 "$?"
assert_contains "standalone prune deletes branch despite repo reference-transaction hook" \
  "$HOOK_OUT" "delete repo=$REPO_HOOK branch=feat/hook-safe"
assert_file_absent "reference-transaction hook did not execute" "$HOOK_MARKER"
assert_eq "feat/hook-safe deleted" "" "$(branch_sha "$REPO_HOOK" feat/hook-safe)"

IFS=$'\t' read -r REPO_REB ORIGIN_REB < <(mkrepo_with_origin) || exit 2
git -C "$REPO_REB" checkout -q -b feat/rebasing-merge origin/main
REBM_TIP="$(git -C "$REPO_REB" rev-parse HEAD)"
git -C "$REPO_REB" checkout -q -b feat/rebasing-apply origin/main
REBA_TIP="$(git -C "$REPO_REB" rev-parse HEAD)"
git -C "$REPO_REB" checkout -q main
make_gone_branch "$REPO_REB" "$ORIGIN_REB" feat/rebasing-merge
make_gone_branch "$REPO_REB" "$ORIGIN_REB" feat/rebasing-apply

WT_REB="$TEST_TMPDIR/wt-rebasing"
git -C "$REPO_REB" worktree add -q --detach "$WT_REB" "$REBM_TIP"
WT_REB_GITDIR="$(git -C "$WT_REB" rev-parse --path-format=absolute --git-dir)"
mkdir -p "$WT_REB_GITDIR/rebase-merge"
printf 'refs/heads/feat/rebasing-merge\n' >"$WT_REB_GITDIR/rebase-merge/head-name"
MAIN_REB_GITDIR="$(git -C "$REPO_REB" rev-parse --path-format=absolute --git-dir)"
mkdir -p "$MAIN_REB_GITDIR/rebase-apply"
printf 'refs/heads/feat/rebasing-apply\n' >"$MAIN_REB_GITDIR/rebase-apply/head-name"

REB_DRY="$(bash "$PRUNE" --repo-dir "$REPO_REB" --dry-run 2>&1)"
assert_exit "mid-rebase dry-run exits 0" 0 "$?"
assert_contains "mid-rebase merge branch kept in dry-run" "$REB_DRY" \
  "keep repo=$REPO_REB branch=feat/rebasing-merge tip=$REBM_TIP reason=rebase-in-progress"
assert_contains "mid-rebase apply branch kept in dry-run" "$REB_DRY" \
  "keep repo=$REPO_REB branch=feat/rebasing-apply tip=$REBA_TIP reason=rebase-in-progress"
REB_LIVE="$(bash "$PRUNE" --repo-dir "$REPO_REB" 2>&1)"
assert_exit "mid-rebase live run exits 0" 0 "$?"
assert_contains "mid-rebase live totals zero deleted" "$REB_LIVE" "totals deleted=0 would_delete=0 kept=2 failed=0 gh_calls=0"
assert_eq "feat/rebasing-merge preserved" "$REBM_TIP" "$(branch_sha "$REPO_REB" feat/rebasing-merge)"
assert_eq "feat/rebasing-apply preserved" "$REBA_TIP" "$(branch_sha "$REPO_REB" feat/rebasing-apply)"
rm -rf -- "$WT_REB_GITDIR/rebase-merge" "$MAIN_REB_GITDIR/rebase-apply"

IFS=$'\t' read -r REPO_CORACE ORIGIN_CORACE < <(mkrepo_with_origin) || exit 2
git -C "$REPO_CORACE" checkout -q -b feat/checkout-race origin/main
CORACE_TIP="$(git -C "$REPO_CORACE" rev-parse HEAD)"
git -C "$REPO_CORACE" checkout -q main
make_gone_branch "$REPO_CORACE" "$ORIGIN_CORACE" feat/checkout-race

CORACE_FLAG="$TEST_TMPDIR/corace-triggered"
CORACE_BIN="$TEST_TMPDIR/corace-git-bin"
mkdir -p "$CORACE_BIN"
cat >"$CORACE_BIN/git" <<EOF
#!/usr/bin/env bash
if [[ ! -f "$CORACE_FLAG" && " \$* " == *" for-each-ref --format=%(worktreepath) refs/heads/feat/checkout-race "* ]]; then
  if [[ -f "$TEST_TMPDIR/corace-first-seen" ]]; then
    "$REAL_GIT" -C "$REPO_CORACE" for-each-ref --format='%(objectname)' refs/reaped/ >"$TEST_TMPDIR/corace-ref"
    : >"$CORACE_FLAG"
    "$REAL_GIT" -C "$REPO_CORACE" checkout -q feat/checkout-race
  else
    : >"$TEST_TMPDIR/corace-first-seen"
  fi
fi
exec "$REAL_GIT" "\$@"
EOF
chmod +x "$CORACE_BIN/git"

CORACE_OUT="$(PATH="$CORACE_BIN:$PATH" bash "$PRUNE" --repo-dir "$REPO_CORACE" 2>&1)"
assert_exit "concurrent checkout race exits 0 and keeps branch" 0 "$?"
assert_contains "concurrent checkout race reports keep checked-out" "$CORACE_OUT" \
  "keep repo=$REPO_CORACE branch=feat/checkout-race tip=$CORACE_TIP reason=checked-out"
assert_eq "concurrently checked-out branch ref preserved" "$CORACE_TIP" "$(branch_sha "$REPO_CORACE" feat/checkout-race)"
assert_eq "checkout race happens after recovery" "$CORACE_TIP" "$(cat "$TEST_TMPDIR/corace-ref")"
assert_eq "occupied branch rolls back recovery" "" "$(git -C "$REPO_CORACE" for-each-ref refs/reaped/)"
assert_eq "concurrently checked-out HEAD remains valid" "$CORACE_TIP" \
  "$(git -C "$REPO_CORACE" rev-parse --verify HEAD 2>/dev/null || true)"

IFS=$'\t' read -r REPO_SUB ORIGIN_SUB < <(mkrepo_with_origin) || exit 2
SUB_BASE_OID="$(git -C "$REPO_SUB" rev-parse HEAD)"
commit_at "$REPO_SUB" "sub-seed.txt" "s" "sub seed" "$OLD_TS"
SUB_NEW_OID="$(git -C "$REPO_SUB" rev-parse HEAD)"
git -C "$REPO_SUB" update-index --add --cacheinfo "160000,$SUB_BASE_OID,submod"
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_SUB" commit -qm "add gitlink"
git -C "$REPO_SUB" push -q origin main
git -C "$REPO_SUB" checkout -q -b feat/submod-update origin/main
git -C "$REPO_SUB" update-index --add --cacheinfo "160000,$SUB_NEW_OID,submod"
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_SUB" commit -qm "bump gitlink"
SUB_TIP="$(git -C "$REPO_SUB" rev-parse HEAD)"
git -C "$REPO_SUB" checkout -q main
make_gone_branch "$REPO_SUB" "$ORIGIN_SUB" feat/submod-update
git -C "$REPO_SUB" config diff.ignoreSubmodules all

SUB_OUT="$(bash "$PRUNE" --repo-dir "$REPO_SUB" 2>&1)"
assert_exit "submodule gitlink update with diff.ignoreSubmodules=all exits 0" 0 "$?"
assert_contains "submodule gitlink update is not falsely proved tree-equal" "$SUB_OUT" \
  "keep repo=$REPO_SUB branch=feat/submod-update tip=$SUB_TIP reason=unproven-offline"
assert_eq "feat/submod-update preserved" "$SUB_TIP" "$(branch_sha "$REPO_SUB" feat/submod-update)"

IFS=$'\t' read -r REPO_SUBPATCH ORIGIN_SUBPATCH < <(mkrepo_with_origin) || exit 2
SP_BASE_OID="$(git -C "$REPO_SUBPATCH" rev-parse HEAD)"
commit_at "$REPO_SUBPATCH" "sp-seed.txt" "s" "sp seed" "$OLD_TS"
SP_NEW_OID="$(git -C "$REPO_SUBPATCH" rev-parse HEAD)"
printf '[submodule "submod"]\n\tpath = submod\n\turl = https://example.invalid/submod.git\n\tignore = all\n' >"$REPO_SUBPATCH/.gitmodules"
git -C "$REPO_SUBPATCH" add .gitmodules
git -C "$REPO_SUBPATCH" update-index --add --cacheinfo "160000,$SP_BASE_OID,submod"
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_SUBPATCH" commit -qm "add submod with ignore=all"
git -C "$REPO_SUBPATCH" push -q origin main

git -C "$REPO_SUBPATCH" checkout -q -b feat/submod-and-file origin/main
printf 'edited-content\n' >"$REPO_SUBPATCH/app.txt"
git -C "$REPO_SUBPATCH" add app.txt
git -C "$REPO_SUBPATCH" update-index --add --cacheinfo "160000,$SP_NEW_OID,submod"
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_SUBPATCH" commit -qm "edit app and bump gitlink"
SP_TIP="$(git -C "$REPO_SUBPATCH" rev-parse HEAD)"

git -C "$REPO_SUBPATCH" checkout -q main
commit_at "$REPO_SUBPATCH" "app.txt" "edited-content" "edit app only on main" "$OLD_TS"
git -C "$REPO_SUBPATCH" push -q origin main
make_gone_branch "$REPO_SUBPATCH" "$ORIGIN_SUBPATCH" feat/submod-and-file
git -C "$REPO_SUBPATCH" config submodule.submod.ignore all
git -C "$REPO_SUBPATCH" config diff.submodule log

SP_OUT="$(bash "$PRUNE" --repo-dir "$REPO_SUBPATCH" 2>&1)"
assert_exit "submodule patch-id guard exits 0" 0 "$?"
assert_contains "submodule+file commit with ignore=all is not falsely proved patch-id" "$SP_OUT" \
  "keep repo=$REPO_SUBPATCH branch=feat/submod-and-file tip=$SP_TIP reason=unproven-offline"
assert_eq "feat/submod-and-file preserved" "$SP_TIP" "$(branch_sha "$REPO_SUBPATCH" feat/submod-and-file)"

IFS=$'\t' read -r REPO_TC ORIGIN_TC < <(mkrepo_with_origin) || exit 2
printf '*.secret diff=secretconv\n' >"$REPO_TC/.gitattributes"
git -C "$REPO_TC" add .gitattributes
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_TC" commit -qm "add textconv gitattributes"
git -C "$REPO_TC" push -q origin main

git -C "$REPO_TC" checkout -q -b feat/textconv-diff origin/main
commit_at "$REPO_TC" "item.secret" "branch-secret-value" "branch secret" "$OLD_TS"
TC_TIP="$(git -C "$REPO_TC" rev-parse HEAD)"
git -C "$REPO_TC" checkout -q main
commit_at "$REPO_TC" "item.secret" "main-secret-value" "main secret" "$OLD_TS"
git -C "$REPO_TC" push -q origin main
make_gone_branch "$REPO_TC" "$ORIGIN_TC" feat/textconv-diff

TC_MARKER="$TEST_TMPDIR/textconv-ran.marker"
TC_SCRIPT="$TEST_TMPDIR/textconv-driver.sh"
cat >"$TC_SCRIPT" <<EOF
#!/usr/bin/env bash
printf 'ran\n' >"$TC_MARKER"
printf 'NORMALIZED\n'
EOF
chmod +x "$TC_SCRIPT"
git -C "$REPO_TC" config diff.secretconv.textconv "$TC_SCRIPT"

TC_OUT="$(bash "$PRUNE" --repo-dir "$REPO_TC" 2>&1)"
assert_exit "textconv guard exits 0" 0 "$?"
assert_file_absent "textconv driver script did not execute" "$TC_MARKER"
assert_contains "differing content under normalizing textconv is kept" "$TC_OUT" \
  "keep repo=$REPO_TC branch=feat/textconv-diff tip=$TC_TIP reason=unproven-offline"
assert_eq "feat/textconv-diff preserved" "$TC_TIP" "$(branch_sha "$REPO_TC" feat/textconv-diff)"

IFS=$'\t' read -r REPO_SYM _ORIGIN_SYM < <(mkrepo_with_origin) || exit 2
SYM_MAIN_TIP="$(git -C "$REPO_SYM" rev-parse main)"
git -C "$REPO_SYM" symbolic-ref refs/heads/alias-main refs/heads/main
git -C "$REPO_SYM" config branch.alias-main.remote origin
git -C "$REPO_SYM" config branch.alias-main.merge refs/heads/deleted-upstream

SYM_OUT="$(bash "$PRUNE" --repo-dir "$REPO_SYM" 2>&1)"
assert_exit "symref alias protection exits 0" 0 "$?"
assert_not_contains "symref alias is skipped" "$SYM_OUT" "branch=alias-main"
assert_eq "symref alias remains intact" "refs/heads/main" \
  "$(git -C "$REPO_SYM" symbolic-ref -q refs/heads/alias-main 2>/dev/null || true)"
assert_eq "target main branch remains intact" "$SYM_MAIN_TIP" "$(branch_sha "$REPO_SYM" main)"

IFS=$'\t' read -r REPO_REL ORIGIN_REL < <(mkrepo_with_origin) || exit 2
mkdir -p "$REPO_REL/sub"
commit_at "$REPO_REL" "sub/shared.txt" "base" "seed sub" "$OLD_TS"
git -C "$REPO_REL" push -q origin main

git -C "$REPO_REL" checkout -q -b feat/relative-outside origin/main
printf 'updated\n' >"$REPO_REL/sub/shared.txt"
printf 'outside-only\n' >"$REPO_REL/outside.txt"
git -C "$REPO_REL" add sub/shared.txt outside.txt
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_REL" commit -qm "edit sub and add outside"
REL_TIP="$(git -C "$REPO_REL" rev-parse HEAD)"

git -C "$REPO_REL" checkout -q main
commit_at "$REPO_REL" "sub/shared.txt" "updated" "edit sub only" "$OLD_TS"
git -C "$REPO_REL" push -q origin main
make_gone_branch "$REPO_REL" "$ORIGIN_REL" feat/relative-outside
git -C "$REPO_REL" config diff.relative true

REL_OUT="$(bash "$PRUNE" --repo-dir "$REPO_REL/sub" 2>&1)"
assert_exit "diff.relative=true from subdir exits 0" 0 "$?"
assert_contains "diff.relative=true does not ignore outside file in patch-id proof" "$REL_OUT" \
  "keep repo=$REPO_REL branch=feat/relative-outside tip=$REL_TIP reason=unproven-offline"
assert_eq "feat/relative-outside preserved" "$REL_TIP" "$(branch_sha "$REPO_REL" feat/relative-outside)"

IFS=$'\t' read -r REPO_BIN ORIGIN_BIN < <(mkrepo_with_origin) || exit 2
printf '\x00\x01\x02seed\x00' >"$REPO_BIN/blob.bin"
git -C "$REPO_BIN" add blob.bin
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_BIN" commit -qm "seed binary"
git -C "$REPO_BIN" push -q origin main

git -C "$REPO_BIN" checkout -q -b feat/binary-diff origin/main
printf '\x00\x01\x02branch-A\x00' >"$REPO_BIN/blob.bin"
git -C "$REPO_BIN" add blob.bin
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_BIN" commit -qm "binary branch A"
BIN_DIFF_TIP="$(git -C "$REPO_BIN" rev-parse HEAD)"

git -C "$REPO_BIN" checkout -q -b feat/binary-same origin/main
printf '\x00\x01\x02main-B\x00' >"$REPO_BIN/blob.bin"
git -C "$REPO_BIN" add blob.bin
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_BIN" commit -qm "binary same as main"
BIN_SAME_TIP="$(git -C "$REPO_BIN" rev-parse HEAD)"

git -C "$REPO_BIN" checkout -q main
printf '\x00\x01\x02main-B\x00' >"$REPO_BIN/blob.bin"
git -C "$REPO_BIN" add blob.bin
GIT_AUTHOR_DATE="@$OLD_TS +0000" GIT_COMMITTER_DATE="@$OLD_TS +0000" \
  git -C "$REPO_BIN" commit -qm "binary main B"
commit_at "$REPO_BIN" "other.txt" "x" "advance main past binary" "$OLD_TS"
git -C "$REPO_BIN" push -q origin main
make_gone_branch "$REPO_BIN" "$ORIGIN_BIN" feat/binary-diff
make_gone_branch "$REPO_BIN" "$ORIGIN_BIN" feat/binary-same

BIN_OUT="$(bash "$PRUNE" --repo-dir "$REPO_BIN" 2>&1)"
assert_exit "binary diff proof exits 0" 0 "$?"
assert_contains "differing binary commit kept" "$BIN_OUT" \
  "keep repo=$REPO_BIN branch=feat/binary-diff tip=$BIN_DIFF_TIP reason=unproven-offline"
assert_eq "feat/binary-diff preserved" "$BIN_DIFF_TIP" "$(branch_sha "$REPO_BIN" feat/binary-diff)"
assert_contains "identical binary patch-id deleted" "$BIN_OUT" \
  "delete repo=$REPO_BIN branch=feat/binary-same tip=$BIN_SAME_TIP method=patch-id"
assert_eq "feat/binary-same deleted" "" "$(branch_sha "$REPO_BIN" feat/binary-same)"

IFS=$'\t' read -r REPO_BIS ORIGIN_BIS < <(mkrepo_with_origin) || exit 2
BIS_GOOD="$(git -C "$REPO_BIS" rev-parse HEAD)"
commit_at "$REPO_BIS" "b1.txt" "1" "b1" "$OLD_TS"
commit_at "$REPO_BIS" "b2.txt" "2" "b2" "$OLD_TS"
git -C "$REPO_BIS" push -q origin main
git -C "$REPO_BIS" checkout -q -b feat/bisecting origin/main
BIS_TIP="$(git -C "$REPO_BIS" rev-parse HEAD)"
make_gone_branch "$REPO_BIS" "$ORIGIN_BIS" feat/bisecting
git -C "$REPO_BIS" bisect start HEAD "$BIS_GOOD" >/dev/null 2>&1

BIS_OUT="$(bash "$PRUNE" --repo-dir "$REPO_BIS" 2>&1)"
assert_exit "active bisect protection exits 0" 0 "$?"
assert_contains "active bisect branch kept" "$BIS_OUT" \
  "keep repo=$REPO_BIS branch=feat/bisecting tip=$BIS_TIP reason=bisect-in-progress"
assert_eq "feat/bisecting preserved during bisect" "$BIS_TIP" "$(branch_sha "$REPO_BIS" feat/bisecting)"
git -C "$REPO_BIS" bisect reset >/dev/null 2>&1
assert_exit "git bisect reset succeeds after prune" 0 "$?"
assert_eq "git bisect reset returns HEAD to feat/bisecting" "refs/heads/feat/bisecting" \
  "$(git -C "$REPO_BIS" symbolic-ref -q HEAD 2>/dev/null || true)"

IFS=$'\t' read -r REPO_GHBIND ORIGIN_GHBIND < <(mkrepo_with_origin) || exit 2
git -C "$REPO_GHBIND" checkout -q -b feat/gh-bound origin/main
commit_at "$REPO_GHBIND" "gb1.txt" "1" "gb1" "$OLD_TS"
commit_at "$REPO_GHBIND" "gb2.txt" "2" "gb2" "$OLD_TS"
GB_TIP="$(git -C "$REPO_GHBIND" rev-parse HEAD)"
git -C "$REPO_GHBIND" checkout -q main
make_gone_branch "$REPO_GHBIND" "$ORIGIN_GHBIND" feat/gh-bound

GB_JSON="$TEST_TMPDIR/gb-list.json"
cat >"$GB_JSON" <<EOF
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/gh-bound",
            "headRefOid": "$GB_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          }
        ]
      }
    }
  }
}
EOF
GB_ARGS_LOG="$TEST_TMPDIR/gb-args.log"
: >"$GH_COUNTER"
: >"$GB_ARGS_LOG"
write_gh_stub "$GH_STUB" "$GB_JSON" "$BRANCH_JSON" "$GH_COUNTER" "ok" "$GB_ARGS_LOG"

GB_LOCAL_OUT="$(GH_REPO="other-org/other-repo" GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_GHBIND" --merged-pr-proof 2>&1)"
assert_exit "non-GitHub bare remote fails closed with exit 0" 0 "$?"
assert_contains "non-GitHub remote keeps branch without GraphQL" "$GB_LOCAL_OUT" \
  "keep repo=$REPO_GHBIND branch=feat/gh-bound tip=$GB_TIP reason=non-github-base-remote"
assert_contains "non-GitHub remote makes zero gh calls" "$GB_LOCAL_OUT" "gh_calls=0"
assert_eq "non-GitHub remote invokes stub zero times" "0" "$(wc -l <"$GH_COUNTER" | tr -d '[:space:]')"
assert_eq "feat/gh-bound preserved for non-GitHub remote" "$GB_TIP" "$(branch_sha "$REPO_GHBIND" feat/gh-bound)"

git -C "$REPO_GHBIND" remote set-url origin "ssh://git@github.com/origin-owner/origin-repo.git"
: >"$GH_COUNTER"
: >"$GB_ARGS_LOG"
GB_GH_OUT="$(GH_HOST="enterprise.example.test" GH_REPO="other-org/other-repo" GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_GHBIND" --merged-pr-proof 2>&1)"
assert_exit "GitHub base remote ignores ambient GH_REPO and exits 0" 0 "$?"
assert_contains "GitHub base remote deletes proven branch" "$GB_GH_OUT" \
  "delete repo=$REPO_GHBIND branch=feat/gh-bound tip=$GB_TIP method=merged-pr"
assert_eq "GraphQL receives explicit github.com host and origin owner/repo with GH_REPO/GH_HOST unset" \
  "host=github.com owner=origin-owner name=origin-repo gh_repo=<unset> gh_host=<unset>" "$(cat "$GB_ARGS_LOG")"
assert_eq "feat/gh-bound deleted once bound to GitHub remote" "" "$(branch_sha "$REPO_GHBIND" feat/gh-bound)"

IFS=$'\t' read -r REPO_SHAD ORIGIN_SHAD < <(mkrepo_with_origin) || exit 2
git -C "$REPO_SHAD" checkout -q -b feat/unlanded-shadow origin/main
commit_at "$REPO_SHAD" "shadow.txt" "unlanded" "unlanded feature" "$OLD_TS"
SHAD_TIP="$(git -C "$REPO_SHAD" rev-parse HEAD)"
git -C "$REPO_SHAD" branch origin/main "$SHAD_TIP"
git -C "$REPO_SHAD" checkout -q main
make_gone_branch "$REPO_SHAD" "$ORIGIN_SHAD" feat/unlanded-shadow

SHAD_OUT="$(bash "$PRUNE" --repo-dir "$REPO_SHAD" 2>&1)"
assert_exit "shadowing local origin/main branch run exits 0" 0 "$?"
assert_contains "local origin/main does not shadow refs/remotes/origin/main" "$SHAD_OUT" \
  "keep repo=$REPO_SHAD branch=feat/unlanded-shadow tip=$SHAD_TIP reason=unproven-offline"
assert_eq "feat/unlanded-shadow preserved despite local origin/main branch" "$SHAD_TIP" \
  "$(branch_sha "$REPO_SHAD" feat/unlanded-shadow)"

IFS=$'\t' read -r REPO_UP ORIGIN_UP < <(mkrepo_with_origin) || exit 2
git -C "$REPO_UP" remote add upstream "$ORIGIN_UP"
git -C "$REPO_UP" fetch -q upstream
git -C "$REPO_UP" remote set-url upstream "https://github.com/up-owner/up-repo.git"
git -C "$REPO_UP" checkout -q -b feat/up-squash upstream/main
commit_at "$REPO_UP" "up1.txt" "1" "up1" "$OLD_TS"
commit_at "$REPO_UP" "up2.txt" "2" "up2" "$OLD_TS"
UP_TIP="$(git -C "$REPO_UP" rev-parse HEAD)"
git -C "$REPO_UP" checkout -q main
make_gone_branch "$REPO_UP" "$ORIGIN_UP" feat/up-squash

UP_JSON="$TEST_TMPDIR/up-list.json"
cat >"$UP_JSON" <<EOF
{
  "data": {
    "repository": {
      "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": null },
        "nodes": [
          {
            "state": "MERGED",
            "headRefName": "feat/up-squash",
            "headRefOid": "$UP_TIP",
            "baseRefName": "main",
            "commits": { "nodes": [] }
          }
        ]
      }
    }
  }
}
EOF
UP_ARGS_LOG="$TEST_TMPDIR/up-args.log"
: >"$GH_COUNTER"
: >"$UP_ARGS_LOG"
write_gh_stub "$GH_STUB" "$UP_JSON" "$BRANCH_JSON" "$GH_COUNTER" "ok" "$UP_ARGS_LOG"

UP_OUT="$(GHX_BIN="$GH_STUB" bash "$PRUNE" --repo-dir "$REPO_UP" --base upstream/main --merged-pr-proof 2>&1)"
assert_exit "non-origin --base upstream/main merged-pr-proof exits 0" 0 "$?"
assert_contains "non-origin --base upstream/main deletes proven branch" "$UP_OUT" \
  "delete repo=$REPO_UP branch=feat/up-squash tip=$UP_TIP method=merged-pr"
assert_eq "non-origin --base upstream/main queries upstream GitHub owner/repo" \
  "host=github.com owner=up-owner name=up-repo gh_repo=<unset> gh_host=<unset>" "$(cat "$UP_ARGS_LOG")"
assert_eq "feat/up-squash deleted via upstream/main PR proof" "" "$(branch_sha "$REPO_UP" feat/up-squash)"

[[ $FAILED -eq 0 ]] || exit 1
