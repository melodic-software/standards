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

MATCH_TARGET="$(physical_dir "$TEST_TMPDIR")/match-target"
mkdir -p "$MATCH_TARGET/sub"
printf '{"sources":{"processes":{"paths":["%s/sub"]},"claude_code":{"paths":["%s"]}}}\n' \
  "$MATCH_TARGET" "$MATCH_TARGET" >"$TEST_TMPDIR/both.json"
printf '{"sources":{"claude_code":{"paths":["%s"]}}}\n' "$MATCH_TARGET" >"$TEST_TMPDIR/session.json"
assert_eq "in-use matcher: a process path is named before a session path" "processes" \
  "$(in_use_match_source "$TEST_TMPDIR/both.json" "$MATCH_TARGET")"
assert_eq "in-use matcher: a session path alone names its source" "claude_code" \
  "$(in_use_match_source "$TEST_TMPDIR/session.json" "$MATCH_TARGET")"

AGY_BRAIN="$TEST_TMPDIR/agy-brain"
mkdir -p "$AGY_BRAIN/brain/conv"
printf '["%s", 5]\n' "$MATCH_TARGET" >"$AGY_BRAIN/brain/conv/active_workspaces.json"
AGY_RPT="$TEST_TMPDIR/agy-report.json"
WORKTREE_IN_USE_CLAUDE_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_CODEX_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_ANTIGRAVITY_DIR="$AGY_BRAIN" \
  in_use_collect_report "$AGY_RPT" 120 "" "$PROC_OK" "$NOW_BASE"
assert_eq "in-use collect: an active Antigravity workspace is in use" "antigravity" \
  "$(in_use_match_source "$AGY_RPT" "$MATCH_TARGET")"

if [[ $(uname -s) == Linux ]]; then
  UNDUMP_DIR="$TEST_TMPDIR/non-dumpable"
  UNDUMP_ARG="$TEST_TMPDIR/non-dumpable-arg"
  mkdir -p "$UNDUMP_DIR" "$UNDUMP_ARG"
  mkfifo "$TEST_TMPDIR/non-dumpable-ready"
  exec {undump_ready}<>"$TEST_TMPDIR/non-dumpable-ready"
  (cd "$UNDUMP_DIR" && exec python3 -I -c 'import ctypes, time; PR_SET_DUMPABLE = 4; p = ctypes.CDLL(None).prctl; p.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]; print(p(PR_SET_DUMPABLE, 0, 0, 0, 0), flush=True); time.sleep(300)' "$UNDUMP_ARG") >&"$undump_ready" &
  UNDUMP_PID=$!
  undump_set=""
  read -r -t 60 -u "$undump_ready" undump_set
  exec {undump_ready}>&-
  assert_eq "non-dumpable owned process: the helper is non-dumpable" 0 "$undump_set"
  UNDUMP_RPT="$TEST_TMPDIR/non-dumpable-report.json"
  undump_rc=0
  WORKTREE_IN_USE_CLAUDE_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_CODEX_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_ANTIGRAVITY_DIR="$EMPTY_AGY" \
    in_use_collect_report "$UNDUMP_RPT" 120 "" /proc "$NOW_BASE" || undump_rc=$?
  undump_verify=0
  undump_notes="$(in_use_verify_report "$UNDUMP_RPT" 2>&1 >/dev/null)" || undump_verify=$?
  assert_eq "non-dumpable owned process: the in-use report stays complete" "0:0" "$undump_rc:$undump_verify"
  ((undump_verify == 0)) || printf '%s\n' "$undump_notes" >&2
  undump_named=no
  [[ "$undump_notes" == *"in-use: partly checked: processes: pid $UNDUMP_PID "*"non-dumpable"* ]] && undump_named=yes
  assert_eq "non-dumpable owned process: the run names the process it could only partly check" yes "$undump_named"
  assert_eq "non-dumpable owned process: a path in its arguments is still in use" "processes" \
    "$(in_use_match_source "$UNDUMP_RPT" "$UNDUMP_ARG")"
  kill "$UNDUMP_PID" 2>/dev/null
  wait "$UNDUMP_PID" 2>/dev/null

  proc_race_rc=0
  python3 -I "$SCRIPT_DIR/../../harness/run-unittest.py" discover -s "$SCRIPT_DIR" -p test_worktree_in_use_proc.py || proc_race_rc=$?
  assert_exit "live /proc scan skips processes that exit during it while keeping fail-closed guards" 0 "$proc_race_rc"
fi

if [[ $(uname -s) == Linux ]]; then
  IFS=$'\t' read -r REPO_USE _ORIGIN_USE < <(mkrepo_with_origin) || exit 2
  printf 'node_modules/\n' >"$REPO_USE/.gitignore"
  mkdir "$REPO_USE/sub"
  printf 'data\n' >"$REPO_USE/sub/data"
  commit_paths_at_old "$REPO_USE" files .gitignore sub/data
  ROOT_USE="$(physical_dir "$TEST_TMPDIR")/root-use"
  mkdir -p "$ROOT_USE" "$CFG/sessions"
  for n in watched cwd open mapped program terminal session claimed; do
    aged_wt "$REPO_USE" "$ROOT_USE/wt-$n" "feat/use-$n"
  done
  # Invariant: the holder reads its path from the environment, because a path among its arguments holds the folder too.
  cat >"$TEST_TMPDIR/hold.py" <<'EOF'
import ctypes, os, pty, sys, time
kind, ready, path = sys.argv[1], os.environ["READY"], os.environ["HOLD"]
libc = ctypes.CDLL(None, use_errno=True)
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.mmap.restype = ctypes.c_void_p
keep = None
if kind == "watched":
    fd = libc.inotify_init()
    for folder in (path, path + "/sub"):
        assert libc.inotify_add_watch(fd, folder.encode(), 0xFFF) >= 0
elif kind == "open":
    keep = open(path + "/sub/data")
elif kind == "mapped":
    fd = os.open(path + "/sub/data", os.O_RDONLY)
    assert libc.mmap(None, 5, 1, 2, fd, 0) not in (None, ctypes.c_void_p(-1).value)
    os.close(fd)
elif kind == "terminal":
    child, keep = pty.fork()
    if child == 0:
        os.chdir(path)
        os.execvp("sh", ["sh"])
    while os.readlink(f"/proc/{child}/cwd") != path:
        time.sleep(0.05)
with open(ready, "w") as out:
    out.write("ready")
while kind == "watched":
    with open(ready, "a") as out:
        out.write(f" {len(os.read(fd, 65536))}")
time.sleep(600)
EOF
  HOLDERS=()
  start_holder() {
    HOLD="$ROOT_USE/wt-$1" READY="$TEST_TMPDIR/ready-$1" python3 -I "$TEST_TMPDIR/hold.py" "$1" &
    HOLDERS+=("$!")
  }
  for n in watched open mapped terminal; do start_holder "$n"; done
  WATCHER="${HOLDERS[0]}"
  (cd "$ROOT_USE/wt-cwd" && exec sleep 600) &
  HOLDERS+=("$!")
  mkdir -p "$ROOT_USE/wt-program/node_modules"
  cp "$(command -v sleep)" "$ROOT_USE/wt-program/node_modules/sleep"
  (exec -a sleep "$ROOT_USE/wt-program/node_modules/sleep" 600) &
  HOLDERS+=("$!")
  for n in watched open mapped terminal; do
    for _ in $(seq 600); do
      [[ -s "$TEST_TMPDIR/ready-$n" ]] && break
      sleep 0.1
    done
    assert_eq "holders: the $n holder is ready" ready "$(head -c 5 "$TEST_TMPDIR/ready-$n" 2>/dev/null)"
  done
  printf '{"pid":%s,"sessionId":"inside","cwd":"%s"}\n' "$$" "$ROOT_USE/wt-session" >"$CFG/sessions/inside.json"
  printf '{"pid":%s,"sessionId":"claimant","cwd":"/"}\n' "$$" >"$CFG/sessions/claimant.json"
  CLAUDE_CONFIG_DIR="$CFG" HOSTNAME="$HOST_NAME" bash "$SCRIPT_DIR/worktree-claim.sh" claim "$ROOT_USE/wt-claimed" \
    --repo-dir "$REPO_USE" --session-id claimant >/dev/null 2>&1
  assert_exit "holders: a live session claims a worktree" 0 "$?"

  RUN_USE="$(PROC_OK=/proc WORKTREE_IN_USE_CODEX_DIR="$EMPTY_CODEX" WORKTREE_IN_USE_ANTIGRAVITY_DIR="$EMPTY_AGY" \
    run_reap --root "$ROOT_USE" --no-cache)"
  assert_eq "holders: a worktree that a program only watches is removed" "remove landed removed" "$(row "$RUN_USE" /wt-watched)"
  assert_dir_absent "holders: the watched worktree is gone" "$ROOT_USE/wt-watched"
  sleep 1
  assert_eq "holders: the watching program lives on and saw the removal" yes \
    "$(kill -0 "$WATCHER" 2>/dev/null && [[ "$(<"$TEST_TMPDIR/ready-watched")" == "ready "* ]] && echo yes)"
  for n in cwd open mapped program terminal; do
    assert_eq "holders: $n keeps the worktree" "keep process-holds kept" "$(row "$RUN_USE" "/wt-$n")"
  done
  assert_eq "holders: an agent session keeps the worktree" "keep in-use kept" "$(row "$RUN_USE" /wt-session)"
  assert_eq "holders: the claim of a live session keeps the worktree" "keep live-lock kept" "$(row "$RUN_USE" /wt-claimed)"
  kill "${HOLDERS[@]}" 2>/dev/null
  wait "${HOLDERS[@]}" 2>/dev/null
  rm -f "$CFG/sessions/inside.json" "$CFG/sessions/claimant.json"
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

landed_counts() {
  (
    set_fact() { :; }
    # shellcheck source=lib/worktree-reap-decide.sh
    source "$SCRIPT_DIR/lib/worktree-reap-decide.sh"
    declare -A DETAIL=()
    worktree_apply_landed_work_row wt "$@" 0 OK why
    printf '%s|%s\n' "$WT_LANDED_UNCOMMITTED" "$WT_LANDED_UNPUSHED"
  )
}
assert_eq "facts: a landed-work row gives its uncommitted and unpushed counts" "7|3" "$(landed_counts 3 none 1 2 4)"
assert_eq "facts: an unknown count in a landed-work row adds nothing" "2|0" "$(landed_counts '?' none '?' 2 '?')"

FACTS_LOG="$TEST_TMPDIR/facts-calls.log"
: >"$FACTS_LOG"
FACTS_SCRIPTS="$TEST_TMPDIR/facts-scripts"
copy_reap_scripts "$FACTS_SCRIPTS"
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

IFS=$'\t' read -r REPO_MERGE _ < <(mkrepo_with_origin) || exit 2
ROOT_MERGE="$TEST_TMPDIR/root-merge"
mkdir -p "$ROOT_MERGE"
printf '[submodule "sub"]\n\tpath = sub\n\turl = https://example.invalid/sub.git\n\tignore = all\n' >"$REPO_MERGE/.gitmodules"
git -C "$REPO_MERGE" update-index --add --cacheinfo "160000,$(printf '1%.0s' {1..40}),sub"
commit_paths_at_old "$REPO_MERGE" "submodule" .gitmodules
for name in own-content own-submodule no-own-content; do
  git -C "$REPO_MERGE" worktree add -q --no-track -b "feat/$name" "$ROOT_MERGE/$name" origin/main >/dev/null 2>&1
  commit_at "$ROOT_MERGE/$name" "first.txt" "first" "first" "$OLD_PARTIAL_TS"
  commit_at "$ROOT_MERGE/$name" "second.txt" "second" "second" "$OLD_PARTIAL_TS"
done
commit_at "$REPO_MERGE" "main.txt" "main" "main" "$OLD_PARTIAL_TS"
for name in own-content own-submodule no-own-content; do
  git -C "$ROOT_MERGE/$name" merge -q --no-ff --no-commit main >/dev/null 2>&1
done
printf 'only in the merge\n' >"$ROOT_MERGE/own-content/merge.txt"
git -C "$ROOT_MERGE/own-content" add merge.txt
git -C "$ROOT_MERGE/own-submodule" update-index --cacheinfo "160000,$(printf '2%.0s' {1..40}),sub"
for name in own-content own-submodule no-own-content; do
  git -C "$ROOT_MERGE/$name" commit -qm "merge main"
done
commit_at "$REPO_MERGE" "first.txt" "first" "first" "$OLD_PARTIAL_TS"
commit_at "$REPO_MERGE" "second.txt" "second" "second" "$OLD_PARTIAL_TS"
git -C "$REPO_MERGE" push -q origin main >/dev/null 2>&1
merge_verdict() {
  bash "$SCRIPT_DIR/landed-work.sh" --worktree "$ROOT_MERGE/$1" --no-peers 2>/dev/null | awk -F'\t' 'NR == 2 { print $5, $6 }'
}
assert_eq "merge commit: a branch whose merge holds its own content is not landed" "no two-dot" "$(merge_verdict own-content)"
assert_eq "merge commit: a branch whose merge moves a submodule with ignore = all is not landed" "no two-dot" "$(merge_verdict own-submodule)"
assert_eq "merge commit: a branch whose content is all on the base is landed" "yes two-dot-empty" "$(merge_verdict no-own-content)"

git -C "$REPO_MERGE" config diff.submodule log
for name in submodule-left-out submodule-landed; do
  git -C "$REPO_MERGE" worktree add -q --no-track -b "feat/$name" "$ROOT_MERGE/$name" origin/main >/dev/null 2>&1
  git -C "$ROOT_MERGE/$name" update-index --cacheinfo "160000,$(printf '2%.0s' {1..40}),sub"
  commit_at "$ROOT_MERGE/$name" "$name.txt" "$name" "$name" "$OLD_PARTIAL_TS"
done
commit_at "$REPO_MERGE" "submodule-left-out.txt" "submodule-left-out" "file only" "$OLD_PARTIAL_TS"
git -C "$REPO_MERGE" push -q origin main >/dev/null 2>&1
assert_eq "submodule with ignore = all: a commit whose submodule change is not on the base is not landed" "no two-dot" "$(merge_verdict submodule-left-out)"
git -C "$REPO_MERGE" update-index --cacheinfo "160000,$(printf '2%.0s' {1..40}),sub"
commit_at "$REPO_MERGE" "submodule-landed.txt" "submodule-landed" "file and submodule" "$OLD_PARTIAL_TS"
commit_at "$REPO_MERGE" "submodule-landed.txt" "changed later" "later" "$OLD_PARTIAL_TS"
git -C "$REPO_MERGE" push -q origin main >/dev/null 2>&1
assert_eq "submodule with ignore = all: a commit that is on the base with its submodule change is landed" "yes range-patchid" "$(merge_verdict submodule-landed)"

if [[ $(uname -s) == Linux ]]; then
  LANE_WT="$(physical_dir "$ROOT_PIPE/wt-2")"
  LANE_CFG="$TEST_TMPDIR/lane-cfg"
  mkdir -p "$LANE_CFG/sessions" "$LANE_CFG/projects"
  git -C "$REPO_PIPE" worktree lock "$LANE_WT" \
    --reason 'lane: lane active on test-host session owner since 2020-01-01T00:00:00Z; unlock when the owning lane is done'
  read -r -a STAT_FIELDS < <(sed 's/.*) //' "/proc/$$/stat")
  stale_note() {
    printf '{"pid":%s,"sessionId":"other","procStart":"%s","cwd":"%s"}\n' "$$" "${STAT_FIELDS[19]}" "$1" >"$LANE_CFG/sessions/other.json"
    CLAUDE_CONFIG_DIR="$LANE_CFG" HOSTNAME=test-host bash "$SCRIPT_DIR/worktree-claim.sh" stale "$LANE_WT" --repo-dir "$REPO_PIPE"
  }
  assert_contains "stale: another live session inside the worktree keeps the lock" "$(stale_note "$LANE_WT")" \
    "live session other (process $$) works in $LANE_WT"
  assert_contains "stale: another live session outside the worktree does not keep the lock" "$(stale_note "$REPO_PIPE")" \
    "stale: session owner on test-host"
  assert_contains "stale: a session directory that is not a POSIX path keeps the lock" "$(stale_note relative/dir)" \
    "cannot resolve session other working directory"
fi

MARKER_WT="$ROOT_PIPE/wt-1"
assert_marker() {
  local where="$1" tree="$2" marker="$3" marker_path
  marker_path="$(git -C "$tree" rev-parse --absolute-git-dir)/${marker%%:*}"
  if [[ "$marker_path" == */ ]]; then mkdir "$marker_path"; else : >"$marker_path"; fi
  assert_eq "landed-work: ${marker%%:*} in $where is reported as ${marker#*:} in progress" "${marker#*:}" \
    "$(bash "$SCRIPT_DIR/landed-work.sh" --worktree "$tree" --no-peers 2>/dev/null | awk -F'\t' 'NR == 2 { print $8 }')"
  rm -rf -- "${marker_path%/}"
}
for marker in rebase-merge/:rebase rebase-apply/:rebase MERGE_HEAD:merge CHERRY_PICK_HEAD:cherry-pick REVERT_HEAD:revert BISECT_LOG:bisect; do
  assert_marker "a worktree" "$MARKER_WT" "$marker"
done
assert_marker "the main checkout" "$REPO_PIPE" MERGE_HEAD:merge

assert_eq "worktree-include: diff reads the worktree after --" \
  "$(bash "$SCRIPT_DIR/worktree-include.sh" diff "$MARKER_WT" 2>&1)" \
  "$(cd "$TEST_TMPDIR" && bash "$SCRIPT_DIR/worktree-include.sh" diff -- "$MARKER_WT" 2>&1)"
bash "$SCRIPT_DIR/worktree-include.sh" diff -- "$MARKER_WT" "$REPO_PIPE" >/dev/null 2>&1
assert_exit "worktree-include: diff refuses a second operand after --" 2 "$?"
bash "$SCRIPT_DIR/worktree-claim.sh" claim --repo-dir "$REPO_PIPE" --session-id dashes -- "$MARKER_WT" >/dev/null 2>&1
assert_contains "worktree-claim: claim reads the path after --" \
  "$(git -C "$REPO_PIPE" worktree list --porcelain)" "session dashes"
bash "$SCRIPT_DIR/worktree-claim.sh" claim --repo-dir "$REPO_PIPE" --session-id dashes -- "$MARKER_WT" extra >/dev/null 2>&1
assert_exit "worktree-claim: a second operand after -- is refused" 2 "$?"
git -C "$REPO_PIPE" worktree unlock "$MARKER_WT"

gathered_age() {
  (
    set_fact() { FACT["$1|$3"]="$4"; }
    # shellcheck source=lib/worktree-age.sh
    source "$SCRIPT_DIR/lib/worktree-age.sh"
    # shellcheck source=lib/worktree-reap-decide.sh
    source "$SCRIPT_DIR/lib/worktree-reap-decide.sh"
    now="$1" stale_days=7 hours=48 on_windows=false in_use_batch_ok=true open_prs_known=yes
    shift
    declare -A FACT=() repo_in_use=() held=() open_prs=() own=() gone=()
    worktree_gather_initial_facts "$MARKER_WT" "$REPO_PIPE" "$@"
    printf '%s|%s\n' "${FACT["$MARKER_WT|stale_aged"]}" "$WT_GATHER_AGE_DAYS"
  )
}
LATER=$(($(date +%s) + 9 * 86400))
assert_eq "facts: a caller without the commit date gets the age in days" "yes|9" "$(gathered_age "$LATER" feat/pipe-1)"
assert_eq "facts: a recent worktree has age 0 and is not stale" "no|0" "$(gathered_age "$((LATER - 9 * 86400))" feat/pipe-1)"
assert_eq "facts: a caller with the commit date gets the same verdict" "yes" \
  "$(gathered_age "$LATER" feat/pipe-1 "$(git -C "$MARKER_WT" log -1 --format=%ct)" | cut -d'|' -f1)"

gathered_age_ok() {
  (
    set_fact() { FACT["$1|$3"]="$4"; }
    # shellcheck source=lib/worktree-age.sh
    source "$SCRIPT_DIR/lib/worktree-age.sh"
    # shellcheck source=lib/worktree-reap-decide.sh
    source "$SCRIPT_DIR/lib/worktree-reap-decide.sh"
    local up="$1" age_secs="$2" g_h="$3" open_flag="$4"
    now="$NOW_BASE" stale_days=14 hours=48 gone_hours="$g_h" on_windows=false in_use_batch_ok=true open_prs_known=yes
    declare -A FACT=() repo_in_use=() held=() open_prs=() own=() gone=()
    [[ "$up" == gone ]] && gone["feat/pipe-1"]=1
    [[ "$up" == own-remote ]] && own["feat/pipe-1"]=1
    [[ "$open_flag" == yes ]] && open_prs["feat/pipe-1"]=1
    touch -d "@$((NOW_BASE - age_secs))" "$MARKER_WT/.git"
    worktree_gather_initial_facts "$MARKER_WT" "$REPO_PIPE" feat/pipe-1 "$((NOW_BASE - age_secs))"
    printf '%s|%s\n' "${FACT["$MARKER_WT|age_ok"]}" "${FACT["$MARKER_WT|open_pr"]}"
  )
}
for spec in \
  "gone:7200:1:no:yes|no:gone >1h clears age gate" \
  "gone:1800:1:no:no|no:gone <1h stays under-age" \
  "gone:7200:4:no:no|no:gone 2h under custom 4h stays under-age" \
  "gone:18000:4:no:yes|no:gone 5h over custom 4h clears age gate" \
  "gone:7200::no:no|no:gone 2h stays under the 48h gate of a caller that sets no gone age" \
  "gone:259200::no:yes|no:gone 72h clears the 48h gate of a caller that sets no gone age" \
  "none:86400:1:no:no|no:upstream none 24h stays under 48h gate" \
  "own-remote:86400:1:no:no|no:own-remote 24h stays under 48h gate" \
  "gone:7200:1:yes:yes|yes:open_pr stays flagged regardless of gone age"; do
  IFS=: read -r up secs gh_v op_f exp desc <<<"$spec"
  assert_eq "gone-hours: $desc" "$exp" "$(gathered_age_ok "$up" "$secs" "$gh_v" "$op_f")"
done

[[ $FAILED -eq 0 ]] || exit 1
