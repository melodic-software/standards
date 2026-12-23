#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG

# shellcheck source=worktree-reap-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/worktree-reap-test-fixtures.sh"
# shellcheck source=lib/worktree-in-use.sh
source "$SCRIPT_DIR/lib/worktree-in-use.sh"

EMPTY_CODEX="$TEST_TMPDIR/codex-empty"
EMPTY_AGY="$TEST_TMPDIR/agy-empty"
mkdir -p "$EMPTY_CODEX" "$EMPTY_AGY"
NOW_BASE=$(date +%s)

MATCH_STUB="$TEST_TMPDIR/match-stub"
mkdir -p "$MATCH_STUB"
printf '{}\n' >"$MATCH_STUB/report.json"
printf 'raise RuntimeError("matcher crashed")\n' >"$MATCH_STUB/worktree_in_use.py"
crash_rc=0
IN_USE_LIB_DIR="$MATCH_STUB" in_use_match_source "$MATCH_STUB/report.json" "$MATCH_STUB" >/dev/null 2>&1 || crash_rc=$?
assert_eq "in-use matcher crash: reads as check failed (2), never as no match (1)" "2" "$crash_rc"
printf 'raise SystemExit(0)\n' >"$MATCH_STUB/worktree_in_use.py"
none_rc=0
IN_USE_LIB_DIR="$MATCH_STUB" in_use_match_source "$MATCH_STUB/report.json" "$MATCH_STUB" >/dev/null 2>&1 || none_rc=$?
assert_eq "in-use matcher with no match: returns 1" "1" "$none_rc"

if [[ $(uname -s) == Linux ]]; then
  UNDUMP_DIR="$TEST_TMPDIR/non-dumpable"
  UNDUMP_ARG="$TEST_TMPDIR/non-dumpable-arg"
  mkdir -p "$UNDUMP_DIR" "$UNDUMP_ARG"
  (cd "$UNDUMP_DIR" && exec python3 -I -c 'import ctypes, time; PR_SET_DUMPABLE = 4; p = ctypes.CDLL(None).prctl; p.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]; p(PR_SET_DUMPABLE, 0, 0, 0, 0); time.sleep(60)' "$UNDUMP_ARG") &
  UNDUMP_PID=$!
  for _ in $(seq 50); do
    [[ -e "/proc/$UNDUMP_PID/environ" && ! -O "/proc/$UNDUMP_PID/environ" ]] && break
    sleep 0.1
  done
  UNDUMP_RPT="$TEST_TMPDIR/non-dumpable-report.json"
  undump_rc=0
  WORKTREE_IN_USE_CLAUDE_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_CODEX_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_ANTIGRAVITY_DIR="$EMPTY_AGY" \
    in_use_collect_report "$UNDUMP_RPT" 120 "" /proc "$NOW_BASE" || undump_rc=$?
  undump_verify=0
  undump_notes="$(in_use_verify_report "$UNDUMP_RPT" 2>&1 >/dev/null)" || undump_verify=$?
  assert_eq "non-dumpable owned process: the in-use report stays complete" "0:0" "$undump_rc:$undump_verify"
  undump_named=no
  [[ "$undump_notes" == *"in-use: partly checked: processes: pid $UNDUMP_PID "*"non-dumpable"* ]] && undump_named=yes
  assert_eq "non-dumpable owned process: the run names the process it could only partly check" yes "$undump_named"
  assert_eq "non-dumpable owned process: a path in its arguments is still in use" "processes" \
    "$(in_use_match_source "$UNDUMP_RPT" "$UNDUMP_ARG")"
  kill "$UNDUMP_PID" 2>/dev/null
  wait "$UNDUMP_PID" 2>/dev/null

  proc_race_rc=0
  python3 -I - "$SCRIPT_DIR/lib/worktree_in_use_proc.py" "$TEST_TMPDIR" <<'PY' || proc_race_rc=$?
import importlib.util
import os
import sys
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("worktree_in_use_proc", sys.argv[1])
assert spec and spec.loader
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

tmp = Path(sys.argv[2]) / "proc-race"
exiting = tmp / "42424"
exiting.mkdir(parents=True)
(exiting / "stat").write_text("42424 (node) S 1 1 1\n", encoding="utf-8")

my_uid = os.getuid()
paths: set[str] = set()
inodes: set[str] = set()
partial: list[str] = []

read_cwd, err = mod._scan_one_proc(exiting, ("/proc", my_uid, False, lambda s, v: s.add(v)), paths, inodes, partial)
assert (read_cwd, err) == (False, None), f"exiting /proc cwd ENOENT should be skipped, got {(read_cwd, err)}"

read_cwd_syn, err_syn = mod._scan_one_proc(exiting, (str(tmp), my_uid, False, lambda s, v: s.add(v)), paths, inodes, partial)
assert err_syn and "unreadable cwd" in err_syn, f"synthetic missing cwd must fail closed, got {(read_cwd_syn, err_syn)}"

zombie = tmp / "42425"
(zombie / "fd").mkdir(parents=True)
(zombie / "stat").write_text("42425 (sh) Z 1 1 1\n", encoding="utf-8")
live_ctx = ("/proc", my_uid, False, lambda s, v: s.add(v))
syn_ctx = (str(tmp), my_uid, False, lambda s, v: s.add(v))
with mock.patch.object(mod.os, "access", return_value=False):
    assert mod._scan_proc_fds(zombie, live_ctx, True, paths) is None
    assert mod._scan_proc_fds(zombie, syn_ctx, True, paths) is not None

live = tmp / "42426"
(live / "fd").mkdir(parents=True)
(live / "stat").write_text("42426 (sh) S 1 1 1\n", encoding="utf-8")
with mock.patch.object(mod.os, "access", return_value=False):
    err_live = mod._scan_proc_fds(live, live_ctx, True, paths)
    assert err_live and "unreadable fd dir" in err_live, f"live unreadable fd dir must fail closed, got {err_live}"
PY
  assert_exit "live /proc scan skips exiting cwd ENOENT and zombie fd races while keeping fail-closed guards" 0 "$proc_race_rc"
fi

decide_with() {
  (
    # shellcheck source=lib/worktree-reap-decide.sh
    source "$SCRIPT_DIR/lib/worktree-reap-decide.sh"
    declare -A FACT=()
    local kv
    for kv in "$@"; do FACT["wt|${kv%%=*}"]="${kv#*=}"; done
    decide wt 1
    printf '%s\n' "$DECISION"
  )
}
AGED_UNKNOWN=(held=no open_pr=no stale_aged=yes detached=no upstream=gone age_ok=yes landed_work=row
  risk=UNKNOWN inprogress=none branch_ok=yes locked=no)
assert_eq "decide: an in-use fact never collected keeps the worktree" "keep in-use-check-failed" \
  "$(decide_with "${AGED_UNKNOWN[@]}" changes=0100)"
assert_eq "decide: an aged dirty unknown-work row with in_use=no is force-removed" "remove aged-force" \
  "$(decide_with "${AGED_UNKNOWN[@]}" in_use=no changes=0100)"
assert_eq "decide: an aged row whose change counts are unknown (worker result missing) is kept" "keep unknown" \
  "$(decide_with "${AGED_UNKNOWN[@]}" in_use=no changes='????')"
PUSHED_UNLANDED=(held=no open_pr=no detached=no age_ok=yes landed_work=row risk=ok inprogress=none branch_ok=yes
  locked=no in_use=no changes=0000 carried_rc=0 held_files_rc=0)
assert_eq "decide: a clean pushed-unlanded worktree whose remote branch exists is kept until worktree_stale_days" \
  "keep pushed-unlanded" "$(decide_with "${PUSHED_UNLANDED[@]}" upstream=present stale_aged=no)"
assert_eq "decide: a clean pushed-unlanded worktree past worktree_stale_days is removed" "remove landed" \
  "$(decide_with "${PUSHED_UNLANDED[@]}" upstream=present stale_aged=yes)"
assert_eq "decide: a clean pushed-unlanded worktree whose remote branch is gone is removed" "remove landed" \
  "$(decide_with "${PUSHED_UNLANDED[@]}" upstream=gone stale_aged=no)"

FACTS_LOG="$TEST_TMPDIR/facts-calls.log"
: >"$FACTS_LOG"
FACTS_SCRIPTS="$TEST_TMPDIR/facts-scripts"
mkdir -p "$FACTS_SCRIPTS/lib"
cp -p "$SCRIPT_DIR/lib/worktree-claim-stale.sh" "$SCRIPT_DIR/lib/landed-work-parallel.sh" \
  "$SCRIPT_DIR/lib/gh.sh" "$SCRIPT_DIR/lib/worktree-path-lib.sh" "$FACTS_SCRIPTS/lib/"
cp -p "$SCRIPT_DIR/landed-work.sh" "$SCRIPT_DIR/worktree-root-resolve.sh" "$SCRIPT_DIR/worktree-root-legacy.sh" \
  "$SCRIPT_DIR/worktree-include.sh" "$SCRIPT_DIR/worktree-claim.sh" "$SCRIPT_DIR/worktree-held-files.sh" "$FACTS_SCRIPTS/"
cat >"$FACTS_SCRIPTS/lib/worktree-facts.sh" <<EOF
#!/usr/bin/env bash
printf 'call\n' >>"$FACTS_LOG"
exec bash "$SCRIPT_DIR/lib/worktree-facts.sh" "\$@"
EOF
IFS=$'\t' read -r REPO_PIPE _ORIGIN_PIPE < <(mkrepo_with_origin) || exit 2
ROOT_PIPE="$TEST_TMPDIR/root-pipe"
mkdir -p "$ROOT_PIPE"
for i in 1 2 3 4 5 6; do
  git -C "$REPO_PIPE" worktree add -q -b "feat/pipe-$i" "$ROOT_PIPE/wt-$i" origin/main >/dev/null 2>&1
  git -C "$ROOT_PIPE/wt-$i" push -q -u origin "feat/pipe-$i" >/dev/null 2>&1
done
PIPE_ERR="$TEST_TMPDIR/pipe.err"
PROC_OK="$TEST_TMPDIR/proc-ok"
mkdir -p "$PROC_OK/100"
ln -s /tmp "$PROC_OK/100/cwd"
CLAUDE_CONFIG_DIR="$TEST_TMPDIR/cfg" HOSTNAME="test-host" WORKTREE_REAP_SCRIPTS="$FACTS_SCRIPTS" \
  WORKTREE_REAP_PROC_ROOT="$PROC_OK" WORKTREE_REAP_NOW="$NOW_BASE" \
  WORKTREE_IN_USE_CLAUDE_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_CODEX_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_ANTIGRAVITY_DIR="$EMPTY_AGY" \
  bash "$REAP" --root "$ROOT_PIPE" --dry-run --no-log --no-pr-proof >/dev/null 2>"$PIPE_ERR"
assert_exit "facts capture: dry-run exits 0" 0 "$?"
assert_eq "facts capture: worktree-facts.sh runs once per repo" "1" "$(wc -l <"$FACTS_LOG" | tr -d '[:space:]')"
assert_not_contains "facts capture: early has_own_remote break produces no Broken pipe" "$(cat "$PIPE_ERR")" "Broken pipe"

AGE_CHECK_OUT="$(
  # shellcheck source=lib/worktree-age.sh
  . "$SCRIPT_DIR/lib/worktree-age.sh"
  wt="$ROOT_PIPE/wt-1"
  ts_fast="$(worktree_last_touch_epoch "$wt" "" 1)"
  worktree_last_touch_epoch "$wt" "" 1 >/dev/null
  fast_file_direct="${WT_AGE_FILE:-none}"
  worktree_last_touch_epoch "$wt" "" 9999999999 >/dev/null
  full_file_direct="${WT_AGE_FILE:-none}"
  printf '%s|%s|%s\n' "${ts_fast:+set}" "$fast_file_direct" "${full_file_direct:+set}"
)"
assert_eq "age cutoff: recent reflog/commit skips file scan while stale cutoff still scans files" \
  "set|none|set" "$AGE_CHECK_OUT"

IFS=$'\t' read -r REPO_PARTIAL _ORIGIN_PARTIAL < <(mkrepo_with_origin) || exit 2
ROOT_PARTIAL="$TEST_TMPDIR/root-partial"
mkdir -p "$ROOT_PARTIAL"
OLD_PARTIAL_TS=$((NOW_BASE - 72 * 3600))
git -C "$REPO_PARTIAL" worktree add -q --no-track -b "feat/before-bad" "$ROOT_PARTIAL/wt-before" origin/main >/dev/null 2>&1
commit_at "$ROOT_PARTIAL/wt-before" "before.txt" "before" "before" "$OLD_PARTIAL_TS"
commit_at "$REPO_PARTIAL" "bad-base.txt" "bad-unique-missing-blob-content" "bad base commit" "$OLD_PARTIAL_TS"
BAD_BLOB_OID="$(git -C "$REPO_PARTIAL" rev-parse HEAD:bad-base.txt)"
git -C "$REPO_PARTIAL" push -q origin main >/dev/null 2>&1
git -C "$REPO_PARTIAL" worktree add -q --no-track -b "feat/after-bad" "$ROOT_PARTIAL/wt-after" origin/main >/dev/null 2>&1
commit_at "$ROOT_PARTIAL/wt-after" "after.txt" "after" "after" "$OLD_PARTIAL_TS"
commit_at "$REPO_PARTIAL" "after.txt" "after" "after" "$OLD_PARTIAL_TS"
git -C "$REPO_PARTIAL" push -q origin main >/dev/null 2>&1
rm -f "$REPO_PARTIAL/.git/objects/${BAD_BLOB_OID:0:2}/${BAD_BLOB_OID:2}"
PARTIAL_OUT="$(bash "$SCRIPT_DIR/landed-work.sh" --repo-dir "$REPO_PARTIAL" --no-peers \
  --worktree "$ROOT_PARTIAL/wt-before" --worktree "$ROOT_PARTIAL/wt-after" 2>/dev/null)"
assert_exit "partial base-window: landed-work exits 0" 0 "$?"
assert_eq "partial base-window: unaffected worktree still classifies as landed" \
  "landed" "$(printf '%s\n' "$PARTIAL_OUT" | awk -F'\t' '$1 ~ /\/wt-after$/ {print $14}')"
assert_eq "partial base-window: affected worktree fails closed as UNKNOWN" \
  "UNKNOWN" "$(printf '%s\n' "$PARTIAL_OUT" | awk -F'\t' '$1 ~ /\/wt-before$/ {print $14}')"
assert_contains "partial base-window: affected worktree reports incomplete base patch-ids" \
  "$(printf '%s\n' "$PARTIAL_OUT" | awk -F'\t' '$1 ~ /\/wt-before$/ {print $15}')" "base-patchid-incomplete"

[[ $FAILED -eq 0 ]] || exit 1
