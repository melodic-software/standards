#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG GIT_COMMON_DIR
export GIT_CONFIG_GLOBAL="${GIT_CONFIG_GLOBAL:-/dev/null}" GIT_CONFIG_NOSYSTEM=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=worktree-facts.sh
source "$SCRIPT_DIR/worktree-facts.sh"

TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
FAILED=0
CASE_NUM=0
EXPECTED_CASES=24

pass() {
  CASE_NUM=$((CASE_NUM + 1))
  printf 'PASS: %s\n' "$1"
}
fail() {
  CASE_NUM=$((CASE_NUM + 1))
  FAILED=$((FAILED + 1))
  printf 'FAIL: %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3" >&2
}
assert_eq() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1" "$3" "$2"; fi; }
load_facts() {
  git -C "$1" worktree list --porcelain -z >"$TEST_TMPDIR/list.z"
  worktree_facts_parse_z "$TEST_TMPDIR/list.z"
}
locked_reason() {
  local i
  for i in "${!WT_FACT_PATH[@]}"; do
    if [[ "${WT_FACT_PATH[$i]}" == "$1" ]]; then printf '%s' "${WT_FACT_LOCKED[$i]}"; fi
  done
}

git init -q "$TEST_TMPDIR/repo"
git -C "$TEST_TMPDIR/repo" config user.email t@example.com
git -C "$TEST_TMPDIR/repo" config user.name Test
printf 'x\n' >"$TEST_TMPDIR/repo/f"
git -C "$TEST_TMPDIR/repo" add f
git -C "$TEST_TMPDIR/repo" commit -q -m init

git -C "$TEST_TMPDIR/repo" worktree add -q "$TEST_TMPDIR/helper" -b helper
helper_reason="$(HOSTNAME=testhost worktree_lock_reason worktree-create.sh sess-owner)"
git -C "$TEST_TMPDIR/repo" worktree lock --reason "$helper_reason" "$TEST_TMPDIR/helper"
load_facts "$TEST_TMPDIR/repo"
GIT_TMPDIR="$(cd "$TEST_TMPDIR" && pwd -P)"
if command -v cygpath >/dev/null 2>&1; then GIT_TMPDIR="$(cygpath -m "$GIT_TMPDIR")"; fi
assert_eq "main checkout path is git's spelling of the fixture" "${WT_FACT_PATH[0]}" "$GIT_TMPDIR/repo"
assert_eq "helper lock: reason round-trips through porcelain" "${WT_FACT_LOCKED[1]}" "$helper_reason"
if worktree_reason_is_ours "${WT_FACT_LOCKED[1]}" sess-owner; then
  pass "helper lock: check-enter token matches the creator"
else
  fail "helper lock: check-enter token matches the creator" "ours" "${WT_FACT_LOCKED[1]}"
fi
assert_eq "helper lock: the added worktree is linked" "${WT_FACT_LINKED[1]}" "yes"
assert_eq "main checkout is not linked" "${WT_FACT_LINKED[0]}" "no"

git -C "$TEST_TMPDIR/repo" worktree add -q "$TEST_TMPDIR/plain" -b plain
claim_reason="$(HOSTNAME=testhost worktree_lock_reason worktree-claim.sh sess-claim)"
git -C "$TEST_TMPDIR/repo" worktree lock --reason "$claim_reason" "$TEST_TMPDIR/plain"
load_facts "$TEST_TMPDIR/repo"
plain_reason="$(locked_reason "$GIT_TMPDIR/plain")"
assert_eq "claimed after a bare add: the claim written is the claim read" "$plain_reason" "$claim_reason"
if worktree_reason_is_ours "$plain_reason" sess-other; then
  fail "foreign session is not the owner" "not ours" "$plain_reason"
else
  pass "foreign session is not the owner"
fi

quoted_reason='"quoted reason"'
backslash_reason='a\nb\\c'
git -C "$TEST_TMPDIR/repo" worktree add -q "$TEST_TMPDIR/quoted" -b quoted
git -C "$TEST_TMPDIR/repo" worktree lock --reason "$quoted_reason" "$TEST_TMPDIR/quoted"
git -C "$TEST_TMPDIR/repo" worktree add -q "$TEST_TMPDIR/backslash" -b backslash
git -C "$TEST_TMPDIR/repo" worktree lock --reason "$backslash_reason" "$TEST_TMPDIR/backslash"
list_out="$(bash "$SCRIPT_DIR/worktree-facts.sh" list "$TEST_TMPDIR/repo")"
load_facts "$TEST_TMPDIR/repo"
quoted_got="$(locked_reason "$GIT_TMPDIR/quoted")"
backslash_got="$(locked_reason "$GIT_TMPDIR/backslash")"
assert_eq "a reason wrapped in double quotes round-trips unchanged" "$quoted_got" "$quoted_reason"
assert_eq "a literal backslash-n and backslash pair round-trip unchanged" "$backslash_got" "$backslash_reason"
assert_eq "list prints the raw quoted reason in the lock_reason column" \
  "$(awk -F'\t' -v p="$GIT_TMPDIR/quoted" '$1 == p { print $7 }' <<<"$list_out")" "$quoted_reason"
assert_eq "list prints the raw backslash reason in the lock_reason column" \
  "$(awk -F'\t' -v p="$GIT_TMPDIR/backslash" '$1 == p { print $7 }' <<<"$list_out")" "$backslash_reason"

git init --bare -q "$TEST_TMPDIR/hub.git"
load_facts "$TEST_TMPDIR/hub.git"
assert_eq "bare hub: the record is bare and has no HEAD" "${WT_FACT_BARE[0]}|${WT_FACT_HEAD[0]}" "yes|"

row="$(worktree_fact_row "/gone" "" "" "?" "?" "none" "" "?" "?" "?" "?" "?" "" "notgit" "path-absent")"
IFS=$'\t' read -r _ _ head _ _ _ _ _ _ _ _ _ _ risk reason <<<"$row"
assert_eq "path-absent: risk and reason keep their columns" "$risk|$reason" "notgit|path-absent"
assert_eq "path-absent: an empty HEAD is a dash, not a missing column" "$head" "-"

row2="$(worktree_fact_row "/gone" "" "" "?" "?" "none" "" "?" "?" "?" "?" "?" "" "EXTRA" "notgit" "path-absent")"
IFS=$'\t' read -r _p _b _h _u _l _m _base _ip _st _us _cf _ut _peers extra risk2 reason2 <<<"$row2"
assert_eq "a new column stays a dash-or-value and does not move risk" "$extra|$risk2|$reason2" "EXTRA|notgit|path-absent"

row3="$(worktree_fact_row "/notgit" "" "" "?" "?" "none" "" "?" "?" "?" "?" "?" "" "notgit" "not-a-worktree-root")"
IFS=$'\t' read -r _p _b _h _u _l _m _base _ip _st _us _cf _ut _peers risk3 reason3 <<<"$row3"
assert_eq "notgit: reason is its own column" "$risk3|$reason3" "notgit|not-a-worktree-root"

encoder="$(grep -Rnl 'lane active on %s' "$SCRIPT_DIR/.." --include='*.sh' | grep -v '\.test\.sh$' | xargs -n1 realpath)"
assert_eq "lock-reason text has one home" "$encoder" "$(realpath "$SCRIPT_DIR/worktree-facts.sh")"
parse_home="$(grep -Rnl 'line#worktree ' "$SCRIPT_DIR/.." --include='*.sh' | grep -v '\.test\.sh$' | xargs -n1 realpath)"
assert_eq "porcelain parse has one home" "$parse_home" "$(realpath "$SCRIPT_DIR/worktree-facts.sh")"

git -C "$TEST_TMPDIR/repo" worktree add -q "$TEST_TMPDIR/bare-lock" -b bare-lock
git -C "$TEST_TMPDIR/repo" worktree lock "$TEST_TMPDIR/bare-lock"
listed="$(bash "$SCRIPT_DIR/worktree-facts.sh" list "$TEST_TMPDIR/repo" | awk -F'\t' -v p="$GIT_TMPDIR/bare-lock" '$1 == p {print $6 "|" $7}')"
assert_eq "list: a reasonless lock reads locked=yes, lock_reason=-" "$listed" "yes|-"

assert_eq "reason_lane: host and session id come back" "$(worktree_reason_lane "$helper_reason")" "testhost sess-owner"
no_session_reason="$(HOSTNAME=testhost worktree_lock_reason worktree-create.sh)"
if worktree_reason_lane "$no_session_reason" >/dev/null; then
  fail "reason_lane: a session-less reason has no lane" "no match" "$no_session_reason"
else
  pass "reason_lane: a session-less reason has no lane"
fi
if worktree_reason_lane "unlock when done" >/dev/null; then
  fail "reason_lane: free text has no lane" "no match" "match"
else
  pass "reason_lane: free text has no lane"
fi

git -C "$TEST_TMPDIR/repo" worktree add -q -b bisect-wt "$TEST_TMPDIR/bisect-wt"
bisect_good="$(git -C "$TEST_TMPDIR/bisect-wt" rev-parse HEAD)"
printf 'one\n' >"$TEST_TMPDIR/bisect-wt/bisect.txt"
git -C "$TEST_TMPDIR/bisect-wt" add bisect.txt
git -C "$TEST_TMPDIR/bisect-wt" commit -qm "bisect step 1"
printf 'two\n' >"$TEST_TMPDIR/bisect-wt/bisect.txt"
git -C "$TEST_TMPDIR/bisect-wt" add bisect.txt
git -C "$TEST_TMPDIR/bisect-wt" commit -qm "bisect step 2"
git -C "$TEST_TMPDIR/bisect-wt" bisect start HEAD "$bisect_good" >/dev/null 2>&1
if worktree_branch_occupied "$TEST_TMPDIR/repo" bisect-wt; then
  assert_eq "worktree_branch_occupied: detects BISECT_START in linked worktree" "$WORKTREE_OCCUPIED_REASON" "bisect-in-progress"
else
  fail "worktree_branch_occupied: detects BISECT_START in linked worktree" "occupied" "unoccupied"
fi
git -C "$TEST_TMPDIR/bisect-wt" bisect reset >/dev/null 2>&1
git -C "$TEST_TMPDIR/repo" worktree remove -f "$TEST_TMPDIR/bisect-wt" >/dev/null 2>&1
if worktree_branch_occupied "$TEST_TMPDIR/repo" bisect-wt; then
  fail "worktree_branch_occupied: clear after bisect reset and worktree removal" "unoccupied" "$WORKTREE_OCCUPIED_REASON"
else
  pass "worktree_branch_occupied: clear after bisect reset and worktree removal"
fi

echo "---"
if [[ "$FAILED" -eq 0 && "$CASE_NUM" -eq "$EXPECTED_CASES" ]]; then
  echo "OK ($CASE_NUM cases)"
  exit 0
fi
echo "FAILED=$FAILED CASES=$CASE_NUM EXPECTED=$EXPECTED_CASES" >&2
exit 1
