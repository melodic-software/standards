#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/real-tool.sh
source "$root/components/lefthook/lib/real-tool.sh"
# shellcheck source=components/lefthook/lib/check-defaults-fixture.sh
source "$root/components/lefthook/lib/check-defaults-fixture.sh"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export HOME="$work/home"
export XDG_DATA_HOME="$work/xdg-data"
unset LOCALAPPDATA CLAUDECODE AI_AGENT STANDARDS_DIR
mkdir -p "$HOME" "$XDG_DATA_HOME"

base_bin="$work/base-bin"
mkdir -p "$base_bin"
for tool in awk bash cat env git mktemp rm sed sh tr; do
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$(real_tool::path "$tool")" >"$base_bin/$tool"
  chmod +x "$base_bin/$tool"
done
clean_path="$base_bin"

script="$root/components/lefthook/lib/pre-push-preflight.sh"
repo="$work/repo"
make_repo "$repo"
mkdir -p "$repo/.github/workflows"
printf 'name: Base\non: push\n' >"$repo/.github/workflows/base.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'base commit'
base_sha="$(git -C "$repo" rev-parse HEAD)"

printf 'name: Clean\non: push\n' >"$repo/.github/workflows/clean.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'add clean workflow'
clean_sha="$(git -C "$repo" rev-parse HEAD)"

fake_bin="$work/fake-bin"
mkdir -p "$fake_bin"
log_file="$work/gh-calls.log"
cat >"$fake_bin/gh" <<EOF
#!/usr/bin/env bash
if [[ "\${1:-}" == "preflight" && "\${2:-}" == "--help" ]]; then
  exit "\${FAKE_GH_PREFLIGHT_HELP_RC:-0}"
fi
printf 'cwd=%s head=%s args=%s\n' "\$PWD" "\$(git rev-parse HEAD)" "\$*" >>"$log_file"
printf 'rules=%s budget=%s\n' "\$STANDARDS_DIR" "\$GH_PREFLIGHT_BUDGET_MS"
if [[ "\${FAKE_GH_PREFLIGHT_RC:-0}" != "0" ]]; then
  printf '[error] (runner-roles) banned runner label\n' >&2
fi
exit "\${FAKE_GH_PREFLIGHT_RC:-0}"
EOF
chmod +x "$fake_bin/gh"

out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'clean workflow change passes pre-push-preflight' 0 "$rc"
assert_contains 'the checks read the shared rules beside the hook' "$out" "rules=$root"
assert_contains 'clean HEAD push invokes gh preflight check --changed --profile=fast with --base and pre-commit --skip' \
  "$(cat "$log_file")" "cwd=$repo head=$clean_sha args=preflight check --changed --profile=fast --base $base_sha --skip "
assert_not_contains 'file length is checked before a push, because a rebase does not run pre-commit' \
  "$(cat "$log_file")" 'max-file-lines'
assert_contains 'pre-push-preflight skips what the commit hook covers, but not biome and shellcheck, which run there without some of their rules' \
  "$(cat "$log_file")" "--skip actionlint,ast-grep,comment-lint,editorconfig,exec-bit,markdownlint,policy-ratchets,pre-commit-content,ruff,typos,yamllint"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'preflight finding blocks push' 1 "$rc"
assert_contains 'blocking output includes preflight diagnostic' "$out" '(runner-roles)'

: >"$log_file"
printf 'dirty unstaged\n' >"$repo/dirty.txt"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'dirty working tree isolates pushed tip in detached worktree' 0 "$rc"
assert_contains 'dirty working tree evaluates pushed commit SHA' "$(cat "$log_file")" "head=$clean_sha"
assert_not_contains 'dirty working tree does not run in dirty checkout' "$(cat "$log_file")" "cwd=$repo "
rm -f "$repo/dirty.txt"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$clean_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'empty push range exits 0' 0 "$rc"
assert_eq 'empty push range invokes no gh preflight command' '' "$(cat "$log_file")"

: >"$log_file"
git -C "$repo" switch -q -c deletes-only "$clean_sha"
git -C "$repo" rm -q .github/workflows/base.yml
git -C "$repo" commit -q -m 'delete a workflow'
deleted_sha="$(git -C "$repo" rev-parse HEAD)"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$deleted_sha" "$clean_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'a push that only deletes files passes when the checks pass' 0 "$rc"
assert_contains 'a push that only deletes files runs the checks' "$(cat "$log_file")" "head=$deleted_sha"
git -C "$repo" switch -q -

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'missing gh-preflight blocks a push' 1 "$rc"
assert_contains 'missing gh-preflight says how to install it' "$out" 'FAIL: gh-preflight missing. Install: gh extension install melodic-software/gh-preflight'
assert_contains 'missing gh-preflight gives the skip setting' "$out" 'git -c checks.skipmissing=gh-preflight push'

out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing GIT_CONFIG_VALUE_0=gh-preflight sh "$script" origin 2>&1)"
rc=$?
assert_exit 'missing gh-preflight honors checks.skipmissing' 0 "$rc"

out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$clean_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'missing gh-preflight does not block a push without changed files' 0 "$rc"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | TMPDIR="$work/missing" PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'a temp folder that cannot be made blocks a push' 1 "$rc"
assert_contains 'a temp folder that cannot be made is named with its fix' "$out" 'then push again. Not a fix: skipping the hook.'

without_disk_space() (
  trap '' XFSZ
  ulimit -f 0 || return
  "$@"
)
if without_disk_space true && ! without_disk_space printf x 2>/dev/null >"$work/probe"; then
  out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" without_disk_space sh "$script" origin 2>&1)"
  rc=$?
  assert_exit 'a temp folder without free space blocks a push' 1 "$rc"
  assert_contains 'a temp folder without free space is named with its fix' "$out" 'then push again. Not a fix: skipping the hook.'
fi

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_RC=3 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'a check that could not run blocks' 3 "$rc"

direct_log="$work/direct-calls.log"
ext_dir="$XDG_DATA_HOME/gh/extensions/gh-preflight"
mkdir -p "$ext_dir"
cat >"$ext_dir/gh-preflight" <<EOF
#!/usr/bin/env bash
printf 'direct=%s cwd=%s args=%s\n' "\$0" "\$PWD" "\$*" >>"$direct_log"
EOF
chmod +x "$ext_dir/gh-preflight"

: >"$log_file"
: >"$direct_log"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'XDG extension binary runs directly without invoking gh' 0 "$rc"
assert_contains 'XDG extension binary receives check args' \
  "$(cat "$direct_log")" "direct=$ext_dir/gh-preflight cwd=$repo args=check --changed --profile=fast --base $base_sha"
assert_eq 'XDG extension binary bypasses gh wrapper' '' "$(cat "$log_file")"
rm -rf "$ext_dir"

local_app="$work/localappdata"
win_ext_dir="$local_app/GitHub CLI/extensions/gh-preflight"
mkdir -p "$win_ext_dir"
cat >"$win_ext_dir/gh-preflight.exe" <<EOF
#!/usr/bin/env bash
printf 'win=%s args=%s\n' "\$0" "\$*" >>"$direct_log"
EOF
chmod +x "$win_ext_dir/gh-preflight.exe"

: >"$log_file"
: >"$direct_log"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | env -u XDG_DATA_HOME LOCALAPPDATA="$local_app" PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'LOCALAPPDATA extension binary runs directly without invoking gh' 0 "$rc"
assert_contains 'LOCALAPPDATA extension binary receives check args' \
  "$(cat "$direct_log")" "win=$win_ext_dir/gh-preflight.exe args=check --changed --profile=fast --base $base_sha"
assert_eq 'LOCALAPPDATA extension binary bypasses gh wrapper' '' "$(cat "$log_file")"
rm -rf "$local_app"

path_bin="$work/path-bin"
mkdir -p "$path_bin"
cat >"$path_bin/gh-preflight" <<EOF
#!/usr/bin/env bash
printf 'path=%s args=%s\n' "\$0" "\$*" >>"$direct_log"
EOF
chmod +x "$path_bin/gh-preflight"

: >"$log_file"
: >"$direct_log"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="$path_bin:$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'PATH gh-preflight binary runs directly without invoking gh' 0 "$rc"
assert_contains 'PATH gh-preflight binary receives check args' \
  "$(cat "$direct_log")" "path=$path_bin/gh-preflight args=check --changed --profile=fast --base $base_sha"
assert_eq 'PATH gh-preflight binary bypasses gh wrapper' '' "$(cat "$log_file")"

mkdir -p "$repo/tools"
cat >"$repo/tools/gh-preflight" <<EOF
#!/usr/bin/env bash
printf 'rel=%s cwd=%s args=%s\n' "\$0" "\$PWD" "\$*" >>"$direct_log"
EOF
chmod +x "$repo/tools/gh-preflight"

: >"$log_file"
: >"$direct_log"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | PATH="tools:$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'relative PATH gh-preflight binary works in detached worktree' 0 "$rc"
assert_contains 'relative PATH binary is resolved to absolute path' \
  "$(cat "$direct_log")" "rel=$repo/tools/gh-preflight "
assert_not_contains 'relative PATH test still runs in detached worktree' \
  "$(cat "$direct_log")" "cwd=$repo "
rm -rf "$repo/tools"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$clean_sha" "$base_sha" | env -u HOME -u XDG_DATA_HOME -u LOCALAPPDATA PATH="$fake_bin:$clean_path" FAKE_GH_PREFLIGHT_HELP_RC=1 sh "$script" origin 2>&1)"
rc=$?
assert_exit 'missing HOME/XDG_DATA_HOME/LOCALAPPDATA still blocks under set -u' 1 "$rc"
assert_contains 'stripped env block prints install hint' "$out" 'gh extension install melodic-software/gh-preflight'

git -C "$repo" checkout -q -b rebased "$base_sha"
printf 'name: Rebased\non: push\n' >"$repo/.github/workflows/rebased.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'rebased commit'
rebased_sha="$(git -C "$repo" rev-parse HEAD)"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/rebased %s refs/heads/rebased %s\n' "$rebased_sha" "$clean_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'force-push after rebase passes pre-push-preflight' 0 "$rc"
assert_contains 'non-ancestor force-push omits stale remote --base' \
  "$(cat "$log_file")" "cwd=$repo head=$rebased_sha args=preflight check --changed --profile=fast"
assert_not_contains 'non-ancestor force-push does not pass old remote SHA as --base' \
  "$(cat "$log_file")" "--base $clean_sha"

git -C "$repo" checkout -q -b main-advanced "$base_sha"
printf 'name: MainOnly\non: push\n' >"$repo/.github/workflows/main-only.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'advance default branch'
main_advanced_sha="$(git -C "$repo" rev-parse HEAD)"
git -C "$repo" update-ref refs/remotes/origin/main "$main_advanced_sha"
git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

git -C "$repo" checkout -q -b rebased-on-main "$main_advanced_sha"
printf 'name: RebasedOnMain\non: push\n' >"$repo/.github/workflows/rebased-on-main.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'rebased onto updated main'
rebased_on_main_sha="$(git -C "$repo" rev-parse HEAD)"

printf 'name: FollowUp\non: push\n' >"$repo/.github/workflows/follow-up.yml"
git -C "$repo" add -A
git -C "$repo" commit -q -m 'fast-forward follow-up'
ff_sha="$(git -C "$repo" rev-parse HEAD)"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/rebased-on-main %s refs/heads/rebased-on-main %s\n' "$rebased_on_main_sha" "$clean_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'rebased force-push with origin/HEAD passes pre-push-preflight' 0 "$rc"
assert_contains 'rebased force-push with origin/HEAD passes default-branch merge-base as --base' \
  "$(cat "$log_file")" "args=preflight check --changed --profile=fast --base $main_advanced_sha"
assert_not_contains 'rebased force-push with origin/HEAD does not pass stale remote SHA' \
  "$(cat "$log_file")" "--base $clean_sha"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/rebased-on-main %s refs/heads/rebased-on-main %s\n' "$ff_sha" "$rebased_on_main_sha" | PATH="$fake_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'fast-forward push with origin/HEAD passes pre-push-preflight' 0 "$rc"
assert_contains 'fast-forward push with origin/HEAD keeps remote SHA as --base' \
  "$(cat "$log_file")" "args=preflight check --changed --profile=fast --base $rebased_on_main_sha"

: >"$log_file"
out="$(cd "$repo" && printf 'refs/heads/rebased-on-main %s refs/heads/rebased-on-main %s\n' "$ff_sha" "$rebased_on_main_sha" | PATH="$fake_bin:$clean_path" STANDARDS_PRE_PUSH_PREFLIGHT_SKIP="" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'STANDARDS_PRE_PUSH_PREFLIGHT_SKIP="" disables default pre-commit skip' 0 "$rc"
assert_not_contains 'empty STANDARDS_PRE_PUSH_PREFLIGHT_SKIP omits --skip' \
  "$(cat "$log_file")" "--skip"

linked="$work/linked"
git -C "$repo" worktree add -q --detach "$linked" "$ff_sha"
init_bin="$work/init-bin"
mkdir -p "$init_bin"
printf '#!/bin/sh\n[ "$2" = --help ] || git init -q "%s"\n' "$work/elsewhere" >"$init_bin/gh"
chmod +x "$init_bin/gh"
out="$(cd "$linked" && printf 'refs/heads/linked %s refs/heads/linked %s\n' "$ff_sha" "$rebased_on_main_sha" | GIT_DIR="$(git rev-parse --absolute-git-dir)" PATH="$init_bin:$clean_path" sh "$script" origin 2>&1)"
rc=$?
assert_exit 'push from a linked worktree passes when a check creates a repository' 0 "$rc"
assert_eq 'a check that creates a repository leaves the main clone usable' \
  false "$(git config --file "$repo/.git/config" core.bare)"
assert_exit 'the repository of the check is created where the check asked for it' 0 \
  "$([[ -d "$work/elsewhere/.git" ]] && echo 0 || echo 1)"

other_standards="$work/other-standards"
write_check_defaults "$other_standards" 5678 1234
mkdir -p "$other_standards/components/lefthook"
cp -R "$root/components/lefthook/lib" "$other_standards/components/lefthook/"
push_with_other_standards() {
  out="$(cd "$repo" && printf 'refs/heads/feat %s refs/heads/feat %s\n' "$ff_sha" "$rebased_on_main_sha" | PATH="$fake_bin:$clean_path" sh "$other_standards/components/lefthook/lib/pre-push-preflight.sh" origin 2>&1)"
  rc=$?
}
push_with_other_standards
assert_exit 'push with another shared budget passes' 0 "$rc"
assert_contains 'gh preflight gets the pre-push budget from check-defaults.json' "$out" 'budget=1234'

budget_of() {
  local budget=""
  (
    source "$other_standards/components/check-defaults/git-hook-budget.sh"
    read_git_hook_budget_ms "$1" budget && printf '%s' "$budget"
  )
}
assert_eq 'another pre-push budget leaves the pre-commit budget alone' 5678 "$(budget_of pre-commit)"
write_check_defaults "$other_standards" 4321 1234
assert_eq 'another pre-commit budget reaches pre-commit' 4321 "$(budget_of pre-commit)"
assert_eq 'another pre-commit budget leaves the pre-push budget alone' 1234 "$(budget_of pre-push)"

overrides="$work/overrides"
mkdir -p "$overrides/.github"
budgets() {
  (cd "$overrides" && printf '%s %s' "$(budget_of pre-commit 2>&1)" "$(budget_of pre-push 2>&1)")
}
assert_eq 'without automation.json both hooks keep the default' '4321 1234' "$(budgets)"

while IFS='|' read -r name expected settings; do
  printf '%s' "$settings" >"$overrides/automation.json"
  assert_eq "$name" "$expected" "$(budgets)"
done <<'EOF'
automation.json without the key keeps the defaults|4321 1234|{ "checks": { "languages": ["shell"] } }
an empty object keeps the defaults|4321 1234|{ "checks": { "gitHookBudgetMs": {} } }
an override of pre-push keeps the default of pre-commit|4321 7000|{ "checks": { "gitHookBudgetMs": { "pre-push": 7000 } } }
an override of pre-commit keeps the default of pre-push|9000 1234|{ "checks": { "gitHookBudgetMs": { "pre-commit": 9000 } } }
both hooks can be overridden|9000 7000|{ "checks": { "gitHookBudgetMs": { "pre-commit": 9000, "pre-push": 7000 } } }
the key at the top level is ignored|4321 1234|{ "gitHookBudgetMs": { "pre-push": 7000 }, "checks": {} }
the key below another section is ignored|4321 1234|{ "checks": {}, "stages": { "gitHookBudgetMs": { "pre-push": 0 } } }
EOF

printf '{ "checks": { "gitHookBudgetMs": { "pre-push": 7000 } } }' >"$overrides/automation.json"
printf '{ "checks": { "gitHookBudgetMs": { "pre-push": 6000 } } }' >"$overrides/.github/automation.json"
assert_eq 'automation.json in the root comes before the one in .github' '4321 7000' "$(budgets)"
printf '{}' >"$overrides/automation.json"
assert_eq 'automation.json in the root without the key still hides the one in .github' '4321 1234' "$(budgets)"
rm "${overrides:?}/automation.json"
assert_eq '.github/automation.json overrides the default when the root has none' '4321 6000' "$(budgets)"
rm "${overrides:?}/.github/automation.json"

for refused in '{ "pre-push": 0 }' '{ "pre-push": 1.5 }' '{ "pre-push": "7000" }' '{ "pre-push": null }' \
  '{ "pre-push": -1 }' '{ "pre-push": [7000] }' 7000 '"7000"' null '[{ "pre-push": 7000 }]'; do
  for file in automation.json .github/automation.json; do
    printf '{ "checks": { "gitHookBudgetMs": %s } }' "$refused" >"$overrides/$file"
    out="$(cd "$overrides" && budget_of pre-push 2>&1)"
    rc=$?
    assert_exit "the override $refused in $file is refused" 1 "$rc"
    assert_contains "the override $refused in $file is refused with the file, the key and the fix" "$out" \
      "$file: checks.gitHookBudgetMs[\"pre-push\"] must be a whole number above 0, so the time budget of this Git hook is unknown. Fix: below checks, write \"gitHookBudgetMs\": { \"pre-push\": <milliseconds> }"
    rm "${overrides:?}/${file:?}"
  done
done
printf '{ "checks": { "gitHookBudgetMs": ' >"$overrides/automation.json"
out="$(cd "$overrides" && budget_of pre-push 2>&1)"
assert_exit 'an automation.json that does not parse is refused' 1 "$?"
assert_contains 'an automation.json that does not parse is named with its fix' "$out" 'automation.json does not parse.'
printf '{}' >"$overrides/automation.json"
chmod a-r "$overrides/automation.json"
if [[ ! -r "$overrides/automation.json" ]]; then
  out="$(cd "$overrides" && budget_of pre-push 2>&1)"
  assert_exit 'an automation.json without read permission is refused' 1 "$?"
  assert_contains 'an automation.json without read permission is named with its fix' "$out" 'Fix: chmod u+r automation.json'
fi

jq_log="$work/jq-calls.log"
printf '#!/bin/sh\necho call >>"%s"\nexec "%s" "$@"\n' "$jq_log" "$(real_tool::path jq)" >"$work/counted-jq"
chmod +x "$work/counted-jq"
printf '{ "checks": {} }' >"$repo/automation.json"
push_with_other_standards
assert_exit 'without the key a push needs neither jq nor Node' 0 "$rc"
assert_contains 'without the key gh preflight gets the default' "$out" 'budget=1234'
printf '{ "checks": { "gitHookBudgetMs": { "pre-push": 7000 } } }' >"$repo/automation.json"
push_with_other_standards
assert_exit 'an override that neither jq nor Node can read stops the push' 1 "$rc"
assert_contains 'an override that cannot be read says what to install' "$out" 'automation.json was not read, because neither jq nor node is on PATH'
mv "$work/counted-jq" "$fake_bin/jq"
push_with_other_standards
assert_exit 'push with an override passes' 0 "$rc"
assert_contains 'gh preflight gets the override' "$out" 'budget=7000'
assert_eq 'a push starts jq once' call "$(cat "$jq_log")"
printf '{ "checks": { "gitHookBudgetMs": { "pre-push": 0 } } }' >"$repo/automation.json"
push_with_other_standards
assert_exit 'an unusable override stops the push' 1 "$rc"
assert_contains 'an unusable override is named with its file' "$out" 'automation.json: checks.gitHookBudgetMs["pre-push"]'
rm "${repo:?}/automation.json" "${fake_bin:?}/jq"

for unusable in '{}' '{ "gitHookBudgetMs": 1234 }' '{ "gitHookBudgetMs": { "pre-commit": 1234 } }' \
  '{ "gitHookBudgetMs": { "pre-commit": 1234 }, "pre-push": 1234 }' \
  '{ "gitHookBudgetMs": { "pre-commit": 1234, "pre-push": "1234" } }' \
  '{ "gitHookBudgetMs": { "pre-commit": 1234, "pre-push": 0 } }' \
  '{ "gitHookBudgetMs": { "pre-commit": 1234, "pre-push": 1.5 } }' ''; do
  printf '%s' "$unusable" >"$other_standards/components/check-defaults/check-defaults.json"
  push_with_other_standards
  assert_exit "check-defaults.json with the content '$unusable' stops the push" 1 "$rc"
  assert_contains "check-defaults.json with the content '$unusable' is named with its fix" "$out" 'has no whole number above 0 for pre-push in gitHookBudgetMs'
  assert_contains "check-defaults.json with the content '$unusable' is refused with the command that repairs it" "$out" 'checkout HEAD -- check-defaults.json'
done

[[ $FAILED -eq 0 ]] || exit 1
