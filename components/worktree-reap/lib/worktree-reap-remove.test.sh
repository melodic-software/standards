#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../worktree-reap-test-fixtures.sh
source "$SCRIPT_DIR/worktree-reap-test-fixtures.sh"
# shellcheck source=run-capped.sh
source "$SCRIPT_DIR/lib/run-capped.sh"
# shellcheck source=worktree-verdicts.sh
source "$SCRIPT_DIR/lib/worktree-verdicts.sh"
# shellcheck source=worktree-facts.sh
source "$SCRIPT_DIR/lib/worktree-facts.sh"
# shellcheck source=worktree-holders.sh
source "$SCRIPT_DIR/lib/worktree-holders.sh"
# shellcheck source=worktree-reap-decide.sh
source "$SCRIPT_DIR/lib/worktree-reap-decide.sh"
# shellcheck source=worktree-recovery.sh
source "$SCRIPT_DIR/lib/worktree-recovery.sh"
# shellcheck source=worktree-age.sh
source "$SCRIPT_DIR/lib/worktree-age.sh"
# shellcheck source=worktree-in-use.sh
source "$SCRIPT_DIR/lib/worktree-in-use.sh"
# shellcheck source=worktree-reap-remove.sh
source "$SCRIPT_DIR/lib/worktree-reap-remove.sh"

scripts="$SCRIPT_DIR"
proc_root="$PROC_OK"
find_printf=true
state_dir="$TEST_TMPDIR/state"
in_use_report="$TEST_TMPDIR/in-use.json"
printf '{"on_win":false,"sources":{"claude_code":{"checked":true,"error":"","paths":[]},"codex":{"checked":true,"error":"","paths":[]},"antigravity":{"checked":true,"error":"","paths":[]},"processes":{"checked":true,"error":"","paths":[]}},"in_use":[],"antigravity_conv_roots":[],"win_lines":[]}\n' >"$in_use_report"
# shellcheck disable=SC2034 # outside-limit: sourced worktree-reap libs read these globals
declare -A FACT=() DETAIL=() HELD_LIST=() INC_OUT=() REL_FOR=() cand_locked=() cand_reason=()
set_fact() { FACT["$1|$3"]="$4"; }
RECOVERY_BUILD_OUTPUT=()
REGEN_ARGS=()
REAL_GIT="$(command -v git)"
export HOSTNAME="$HOST_NAME" CLAUDE_CONFIG_DIR="$CFG"
now="$(($(date +%s) + 20 * 86400))"
stale_days=14
release_days=14
CUR_REPO=""
CUR_WT=""
CUR_HD=""
CUR_SLUG=""
CUR_FP=""

mk_win_shim() {
  local dir="$TEST_TMPDIR/win-shim-$1"
  mkdir -p "$dir"
  printf '#!/usr/bin/env bash\necho %s\n' "$1" >"$dir/uname"
  printf '%s\n' '#!/usr/bin/env bash' '[[ "$*" == *Win32_Process* ]] || exit 0' >"$dir/powershell.exe"
  printf 'printf %%s %q\n' "$2" >>"$dir/powershell.exe"
  is_windows || printf '#!/usr/bin/env bash\nprintf "%%s\\n" "${@: -1}"\n' >"$dir/cygpath"
  chmod +x "$dir"/*
  printf '%s' "$dir"
}

validate_timeout_seconds 180 WORKTREE_REAP_FETCH_TIMEOUT test-prog >/dev/null 2>&1
assert_exit "validate_timeout_seconds accepts positive integer" 0 "$?"
for bad in 0 -5 abc ""; do
  err_out="$(validate_timeout_seconds "$bad" WORKTREE_REAP_FETCH_TIMEOUT test-prog 2>&1)"
  assert_exit "validate_timeout_seconds rejects '$bad' with exit 2" 2 "$?"
  assert_contains "validate_timeout_seconds names variable for '$bad'" "$err_out" "test-prog: WORKTREE_REAP_FETCH_TIMEOUT must be a positive integer"
done

NO_TO_BIN="$TEST_TMPDIR/no-timeout-bin"
path_without "$NO_TO_BIN" timeout gtimeout
LOCK_TEST="$TEST_TMPDIR/fd9-lock"
FD9_STATE="$TEST_TMPDIR/fd9-state"
(
  exec 9>>"$LOCK_TEST"
  PATH="$NO_TO_BIN" with_timeout 2 bash -c 'if { true >&9; } 2>/dev/null; then echo open; else echo closed; fi' >"$FD9_STATE"
)
assert_eq "with_timeout fallback closes fd 9 in child" "closed" "$(cat "$FD9_STATE")"
t0=$SECONDS
PATH="$NO_TO_BIN" with_timeout 1 sleep 20 >/dev/null 2>&1
rc_to=$?
dt=$((SECONDS - t0))
assert_exit "with_timeout fallback returns 124 on timeout" 124 "$rc_to"
if ((dt < 10)); then
  pass "with_timeout fallback terminates stalled command quickly (${dt}s)"
else
  _fail_with "with_timeout fallback terminates stalled command quickly" "took ${dt}s"
fi

setup_wt() {
  local name="$1" mode="${2:-landed}" r _o wt hd slug fp rec_dir
  IFS=$'\t' read -r r _o < <(mkrepo_with_origin) || exit 2
  printf '*.env\n*.tmp\n.work/\n' >"$r/.gitignore"
  printf '*.env\n' >"$r/.worktreeinclude"
  commit_paths_at_old "$r" "add ignore" .gitignore .worktreeinclude
  printf 'main-v1\n' >"$r/app.env"
  wt="$TEST_TMPDIR/wt-$name"
  git -C "$r" worktree add -q --no-track -b "feat/$name" "$wt" origin/main >/dev/null 2>&1
  bash "$SCRIPT_DIR/worktree-include.sh" copy --from "$r" --to "$wt" >/dev/null 2>&1
  touch -d "@$OLD_TS" "$wt/.git"
  hd="$(git -C "$wt" rev-parse HEAD)"
  rec_dir="$TEST_TMPDIR/rec-$name"
  mkdir -p "$rec_dir"
  slug="$(recovery_branch_slug "feat/$name" "$hd" "$wt")"
  fp="$(worktree_content_fingerprint "$wt")"
  recovery_write "$r" "$wt" "$slug" "$hd" "$rec_dir" "$now" 1024 10 >/dev/null 2>&1 || exit 2
  FACT["$wt|held"]=no
  FACT["$wt|in_use"]=no
  FACT["$wt|open_pr"]=no
  FACT["$wt|stale_aged"]=no
  FACT["$wt|detached"]=no
  FACT["$wt|upstream"]=none
  FACT["$wt|age_ok"]=yes
  FACT["$wt|landed_work"]=ok
  FACT["$wt|inprogress"]=none
  FACT["$wt|changes"]=0000
  FACT["$wt|risk"]=landed
  FACT["$wt|carried_rc"]=0
  FACT["$wt|held_files_rc"]=0
  FACT["$wt|aged"]=no
  FACT["$wt|branch_ok"]=yes
  FACT["$wt|locked"]=no
  cand_locked["$wt"]=no
  cand_reason["$wt"]=""
  INC_OUT["$wt"]=""
  if [[ "$mode" == aged-carried ]]; then
    printf 'v1\n' >"$wt/app.env"
    printf 'held\n' >"$wt/extra.tmp"
    FACT["$wt|carried_rc"]=1
    FACT["$wt|carried_status"]=MODIFIED
    FACT["$wt|held_files_rc"]=1
    FACT["$wt|aged"]=yes
    INC_OUT["$wt"]="$(bash "$SCRIPT_DIR/worktree-include.sh" diff "$wt" --main-root "$r" --worktree-only 2>/dev/null || true)"
    fp="$(worktree_content_fingerprint "$wt")"
  fi
  CUR_REPO="$r"
  CUR_WT="$wt"
  CUR_HD="$hd"
  CUR_SLUG="$slug"
  CUR_FP="$fp"
}

setup_wt carried_full aged-carried
printf 'second-carried-file\n' >"$CUR_WT/zzz.env"
CUR_FP="$(worktree_content_fingerprint "$CUR_WT")"
out_cf="$(worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/carried_full" \
  --head "$CUR_HD" --verdict "remove aged" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows false --carried-mode full-diff --windows-mode git-move --chmod-retry false 2>&1)"
rc_cf=$?
assert_eq "carried-mode full-diff: produces no log output" "" "$out_cf"
assert_exit "carried-mode full-diff: refuses when carried diff text changed" 1 "$rc_cf"
assert_dir_exists "carried-mode full-diff: preserves worktree" "$CUR_WT"

setup_wt carried_status aged-carried
printf 'second-carried-file\n' >"$CUR_WT/zzz.env"
CUR_FP="$(worktree_content_fingerprint "$CUR_WT")"
worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/carried_status" \
  --head "$CUR_HD" --verdict "remove aged" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows false --carried-mode status-only --windows-mode git-move --chmod-retry false
rc_cs=$?
assert_exit "carried-mode status-only: proceeds when carried exit code and status are unchanged" 0 "$rc_cs"
assert_eq "carried-mode status-only: reports removed outcome" "remove aged removed" \
  "$REMOVE_VERDICT $REMOVE_REASON $REMOVE_OUTCOME"
assert_dir_absent "carried-mode status-only: removes worktree" "$CUR_WT"

FAIL_ONCE_BIN="$TEST_TMPDIR/fail-once-git"
mkdir -p "$FAIL_ONCE_BIN"
FAIL_ONCE_FLAG="$TEST_TMPDIR/remove-attempt"
cat >"$FAIL_ONCE_BIN/git" <<EOF
#!/usr/bin/env bash
if [[ "\$3" == worktree && "\$4" == remove ]]; then
  if [[ ! -f "$FAIL_ONCE_FLAG" ]]; then
    : >"$FAIL_ONCE_FLAG"
    exit 1
  fi
fi
exec "$REAL_GIT" "\$@"
EOF
chmod +x "$FAIL_ONCE_BIN/git"

setup_wt retry_off landed
git -C "$CUR_REPO" worktree lock --reason "$(make_lock_reason retry-off)" "$CUR_WT"
cand_locked["$CUR_WT"]=yes
cand_reason["$CUR_WT"]="$(make_lock_reason retry-off)"
FACT["$CUR_WT|locked"]=yes
FACT["$CUR_WT|stale_rc"]=0
rm -f "$FAIL_ONCE_FLAG"
PATH="$FAIL_ONCE_BIN:$PATH" worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/retry_off" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked yes --lock-reason "${cand_reason[$CUR_WT]}" \
  --on-windows false --carried-mode full-diff --windows-mode git-move --chmod-retry false
assert_exit "chmod-retry false: fails after first git worktree remove error" 1 "$?"
assert_eq "chmod-retry false: returns remove-failed outcome" "remove landed remove-failed" \
  "$REMOVE_VERDICT $REMOVE_REASON $REMOVE_OUTCOME"
assert_file_exists "chmod-retry false: relocks worktree on failure" \
  "$(git -C "$CUR_WT" rev-parse --absolute-git-dir)/locked"

setup_wt retry_on landed
rm -f "$FAIL_ONCE_FLAG"
PATH="$FAIL_ONCE_BIN:$PATH" worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/retry_on" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows false --carried-mode status-only --windows-mode git-move --chmod-retry true
assert_exit "chmod-retry true: succeeds on retry after chmod" 0 "$?"
assert_eq "chmod-retry true: returns removed outcome" "remove landed removed" \
  "$REMOVE_VERDICT $REMOVE_REASON $REMOVE_OUTCOME"
assert_dir_absent "chmod-retry true: removes worktree" "$CUR_WT"

WIN_SHIM="$(mk_win_shim MINGW64 'other.exe')"
setup_wt win_gitmove landed
PATH="$WIN_SHIM:$PATH" worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/win_gitmove" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows true --carried-mode full-diff --windows-mode git-move --chmod-retry false
assert_exit "windows-mode git-move: removes via git worktree move + remove" 0 "$?"
assert_eq "windows-mode git-move: records .reap- moved path" "$CUR_WT.reap-$$" "$REMOVE_GONE_PATH"
assert_dir_absent "windows-mode git-move: worktree removed" "$CUR_WT"

setup_wt win_trashmv landed
PATH="$WIN_SHIM:$PATH" worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/win_trashmv" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows true --carried-mode status-only --windows-mode trash-mv --chmod-retry true
assert_exit "windows-mode trash-mv: renames worktree to cleanup trash path" 0 "$?"
assert_eq "windows-mode trash-mv: returns trash path" "$CUR_WT.cleanup-trash-$$" "$REMOVE_GONE_PATH"
assert_dir_absent "windows-mode trash-mv: original path moved" "$CUR_WT"
assert_dir_exists "windows-mode trash-mv: trash destination exists for caller sweep" "$REMOVE_GONE_PATH"

setup_wt head_moved landed
commit_at "$CUR_WT" late.txt late late "$NOW_TS"
worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/head_moved" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows false --carried-mode status-only --windows-mode git-move --chmod-retry false
assert_exit "guard head-moved: refuses removal" 1 "$?"
assert_eq "guard head-moved: returns keep head-moved kept" "keep head-moved kept" \
  "$REMOVE_VERDICT $REMOVE_REASON $REMOVE_OUTCOME"

setup_wt sub_unread landed
printf '[submodule "broken\n' >"$CUR_WT/.gitmodules"
guard_reason="" on_windows=false repo="$CUR_REPO"
worktree_removal_guard "$CUR_WT" feat/sub_unread "$CUR_HD" 2>/dev/null
assert_exit "guard submodules-unreadable: refuses removal" 1 "$?"
assert_eq "guard submodules-unreadable: names the reason" submodules-unreadable "$guard_reason"
printf '# none\n' >"$CUR_WT/.gitmodules"
worktree_removal_guard "$CUR_WT" feat/sub_unread "$CUR_HD"
assert_exit "guard submodules-unreadable: a .gitmodules without a path allows removal" 0 "$?"

setup_wt fp_changed landed
printf 'edited\n' >"$CUR_WT/README.md"
worktree_remove_guarded \
  --repo "$CUR_REPO" --path "$CUR_WT" --branch "feat/fp_changed" \
  --head "$CUR_HD" --verdict "remove landed" --rec-slug "$CUR_SLUG" \
  --pre-fp "$CUR_FP" --now "$now" --stale-days 14 --release-days 14 \
  --idle-minutes 120 --scripts "$SCRIPT_DIR" --locked no --lock-reason "" \
  --on-windows false --carried-mode status-only --windows-mode git-move --chmod-retry false
assert_exit "guard tree-changed-after-archive: refuses removal" 1 "$?"
assert_eq "guard tree-changed-after-archive: returns keep tree-changed-after-archive kept" "keep tree-changed-after-archive kept" \
  "$REMOVE_VERDICT $REMOVE_REASON $REMOVE_OUTCOME"

setup_non_ancestor_wt() {
  local name="$1" risk="$2" r _o wt hd slug fp rec_dir
  IFS=$'\t' read -r r _o < <(mkrepo_with_origin) || exit 2
  printf '*.env\n*.tmp\n.work/\n' >"$r/.gitignore"
  printf '*.env\n' >"$r/.worktreeinclude"
  commit_paths_at_old "$r" "add ignore" .gitignore .worktreeinclude
  printf 'main-v1\n' >"$r/app.env"
  wt="$TEST_TMPDIR/wt-$name"
  git -C "$r" worktree add -q --no-track -b "feat/$name" "$wt" origin/main >/dev/null 2>&1
  bash "$SCRIPT_DIR/worktree-include.sh" copy --from "$r" --to "$wt" >/dev/null 2>&1
  commit_at "$wt" "$name.txt" "$name" "$name" "$OLD_TS"
  touch -d "@$OLD_TS" "$wt/.git"
  hd="$(git -C "$wt" rev-parse HEAD)"
  rec_dir="$TEST_TMPDIR/rec-$name"
  mkdir -p "$rec_dir"
  slug="$(recovery_branch_slug "feat/$name" "$hd" "$wt")"
  fp="$(worktree_content_fingerprint "$wt")"
  recovery_write "$r" "$wt" "$slug" "$hd" "$rec_dir" "$now" 1024 10 >/dev/null 2>&1 || exit 2
  FACT["$wt|held"]=no
  FACT["$wt|in_use"]=no
  FACT["$wt|open_pr"]=no
  FACT["$wt|stale_aged"]=no
  FACT["$wt|detached"]=no
  FACT["$wt|upstream"]=none
  FACT["$wt|age_ok"]=yes
  FACT["$wt|landed_work"]=ok
  FACT["$wt|inprogress"]=none
  FACT["$wt|changes"]=0000
  FACT["$wt|risk"]="$risk"
  FACT["$wt|carried_rc"]=0
  FACT["$wt|held_files_rc"]=0
  FACT["$wt|aged"]=no
  FACT["$wt|branch_ok"]=yes
  FACT["$wt|locked"]=no
  cand_locked["$wt"]=no
  cand_reason["$wt"]=""
  INC_OUT["$wt"]=""
  if [[ "$risk" == STRANDED ]]; then
    FACT["$wt|release"]=yes
  else
    unset 'FACT[$wt|release]'
  fi
  CUR_REPO="$r"
  CUR_WT="$wt"
  CUR_HD="$hd"
  CUR_SLUG="$slug"
  CUR_FP="$fp"
}

on_windows=false
idle_minutes=120
failed=0
emit_record() { :; }
emit_kept() { :; }

setup_non_ancestor_wt squash_landed landed
repo="$CUR_REPO" path="$CUR_WT" branch="feat/squash_landed" verdict="remove landed"
out_sl="$(remove_if_unchanged "$CUR_HD" "$CUR_SLUG" "$CUR_FP" 2>&1)"
assert_exit "remove_if_unchanged: proven-landed non-ancestor worktree removes cleanly" 0 "$?"
assert_dir_absent "remove_if_unchanged: proven-landed non-ancestor worktree is removed" "$CUR_WT"
assert_eq "remove_if_unchanged: proven-landed non-ancestor branch is deleted" "" \
  "$(git -C "$CUR_REPO" rev-parse -q --verify refs/heads/feat/squash_landed || true)"
assert_eq "remove_if_unchanged: recovery ref survives at analyzed HEAD" "$CUR_HD" \
  "$(git -C "$CUR_REPO" rev-parse -q --verify "$RECOVERY_REF" || true)"
assert_contains "remove_if_unchanged: logs deleted landed branch" "$out_sl" "deleted landed branch feat/squash_landed"

setup_non_ancestor_wt ok_unlanded ok
FACT["$CUR_WT|upstream"]=gone
repo="$CUR_REPO" path="$CUR_WT" branch="feat/ok_unlanded" verdict="remove landed"
remove_if_unchanged "$CUR_HD" "$CUR_SLUG" "$CUR_FP" >/dev/null 2>&1
assert_exit "remove_if_unchanged: risk=ok non-ancestor worktree removes cleanly" 0 "$?"
assert_dir_absent "remove_if_unchanged: risk=ok worktree is removed" "$CUR_WT"
assert_eq "remove_if_unchanged: risk=ok non-ancestor branch is not force-deleted" "$CUR_HD" \
  "$(git -C "$CUR_REPO" rev-parse -q --verify refs/heads/feat/ok_unlanded || true)"

setup_non_ancestor_wt released_stranded STRANDED
repo="$CUR_REPO" path="$CUR_WT" branch="feat/released_stranded" verdict="remove released"
remove_if_unchanged "$CUR_HD" "$CUR_SLUG" "$CUR_FP" >/dev/null 2>&1
assert_exit "remove_if_unchanged: released STRANDED worktree removes cleanly" 0 "$?"
assert_dir_absent "remove_if_unchanged: released STRANDED worktree is removed" "$CUR_WT"
assert_eq "remove_if_unchanged: released STRANDED non-ancestor branch is not force-deleted" "$CUR_HD" \
  "$(git -C "$CUR_REPO" rev-parse -q --verify refs/heads/feat/released_stranded || true)"

setup_non_ancestor_wt landed_rec_lost landed
rec_checks=0
eval "orig_recovery_valid() $(declare -f recovery_valid | tail -n +2)"
recovery_valid() {
  rec_checks=$((rec_checks + 1))
  ((rec_checks == 1)) || return 1
  orig_recovery_valid "$@"
}
repo="$CUR_REPO" path="$CUR_WT" branch="feat/landed_rec_lost" verdict="remove landed"
remove_if_unchanged "$CUR_HD" "$CUR_SLUG" "$CUR_FP" >/dev/null 2>&1
assert_exit "remove_if_unchanged: still returns 0 after worktree removal when recovery check fails before branch delete" 0 "$?"
assert_eq "remove_if_unchanged: refuses force-deleting landed branch when recovery ref check fails" "$CUR_HD" \
  "$(git -C "$CUR_REPO" rev-parse -q --verify refs/heads/feat/landed_rec_lost || true)"
eval "recovery_valid() $(declare -f orig_recovery_valid | tail -n +2)"
unset -f orig_recovery_valid

[[ $FAILED -eq 0 ]] || exit 1
