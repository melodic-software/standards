#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export CLAUDECODE=1

assert_contains 'pipeline.yaml includes standards-lua by default' "$(<"$root/components/lefthook/pipeline.yaml")" 'standards-lua'
for slice in "$root"/components/lefthook/*.yaml; do
  case "${slice##*/}" in
    lua.yaml | pipeline.yaml | default.yaml) continue ;;
    *) ;;
  esac
  assert_not_contains "${slice##*/} leaves Lua out" "$(<"$slice")" 'lua'
done

remote_repo="$work/remote"
make_repo "$remote_repo"
mkdir -p "$remote_repo/components/lefthook"
cp -R "$root/.lefthook" "$remote_repo/"
cp -R "$root/components/lua" "$remote_repo/components/"
cp -R "$root/components/lefthook/lib" "$root"/components/lefthook/*.yaml "$remote_repo/components/lefthook/"
git -C "$remote_repo" add -A
git -C "$remote_repo" commit -q -m 'seed remote'

consumer="$work/consumer"
make_repo "$consumer"
cat >"$consumer/lefthook.yml" <<YAML
min_version: "2.0.5"
glob_matcher: doublestar
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lua.yaml
YAML
git -C "$consumer" add lefthook.yml
git -C "$consumer" commit -q -m 'use the slice'
(cd "$consumer" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches lua.yaml' 0 "$?"

check_place_in_pipeline() {
  local both="$work/both" jobs lua_count
  make_repo "$both"
  sed 's|^\( *- components/lefthook/\)lua.yaml$|&\n\1default.yaml|' "$consumer/lefthook.yml" >"$both/lefthook.yml"
  (cd "$both" && lefthook install >/dev/null 2>&1)
  jobs="$(cd "$both" && lefthook dump --format json | jq -c '."pre-commit".jobs[] | select(.name == "standards-pipeline") | .group')"
  assert_eq 'beside default.yaml, the format group still ends before the lint group starts' \
    '[true,["standards-format","standards-lint"]]' "$(jq -c '[.piped, [.jobs[].name]]' <<<"$jobs")"
  assert_eq 'beside default.yaml, standards-lua runs once in the format group' \
    'standards-lua standards-format-shell' \
    "$(jq -r '[.jobs[0].group.jobs[].name | select(. == "standards-lua" or . == "standards-format-shell")] | join(" ")' <<<"$jobs")"
  lua_count="$(jq -r '[.. | objects | select(.name? == "standards-lua")] | length' <<<"$jobs")"
  assert_eq 'listing both lua.yaml and default.yaml does not duplicate standards-lua' '1' "$lua_count"
}
check_place_in_pipeline

shims="$work/shims"
mkdir -p "$shims"
PATH="$shims:$PATH"

fake_tool() {
  printf '#!/usr/bin/env bash\n%s\n' "$2" >"$shims/$1"
  chmod +x "$shims/$1"
}

fake_stylua_that_removes_one_space_per_run() {
  fake_tool stylua 'mode="$1"
while [[ "$1" != -- ]]; do shift; done
shift
printf "%s\n" "$@" >"'"$work"'/stylua-files.log"
if [[ "$mode" == --check ]]; then
  ! grep -q "  " -- "$@"
else
  echo run >>"'"$work"'/stylua-runs.log"
  sed -i "s/  / /" -- "$@"
fi'
}

no_findings='printf "Results:\n0 errors\n0 warnings\n0 parse errors\n"'

stage() {
  local path="$consumer/$1"
  mkdir -p "${path%/*}"
  printf '%s\n' "${@:2}" >"$path"
  git -C "$consumer" add -- "$1"
}

unstage() {
  git -C "$consumer" rm -qf -- "$1"
}

run_slice() {
  rm -f "$work"/stylua-{files,runs}.log
  out="$(cd "$consumer" && lefthook run pre-commit --force 2>&1)"
  rc=$?
}

check_formatting() {
  fake_stylua_that_removes_one_space_per_run
  fake_tool selene "$no_findings"
  stage 'src/deep folder/app.lua' 'x   = 1'
  stage -top.lua 'y  = 1'
  run_slice
  assert_exit 'files that StyLua can format pass' 0 "$rc"
  assert_eq 'the formatted file is staged' 'x = 1' "$(git -C "$consumer" show ':src/deep folder/app.lua')"
  assert_eq 'a file in the root is staged too' 'y = 1' "$(git -C "$consumer" show ':-top.lua')"
  assert_line_count 'StyLua runs until --check passes' "$work/stylua-runs.log" 2
  run_slice
  assert_file_absent 'StyLua rewrites nothing in a formatted file' "$work/stylua-runs.log"

  stage -top.lua "y$(printf '%20s' '')= 1"
  run_slice
  assert_nonzero 'a file that StyLua keeps rewriting fails' "$rc"
  assert_contains 'the message names the limit' "$out" 'StyLua still rewrites a staged Lua file after 5 runs. Fix: '
  stage -top.lua 'y = 1'
}

check_left_out_files() {
  stage .gitattributes 'bare.lua linguist-vendored' 'valued.lua linguist-vendored=true' \
    'generated.lua linguist-generated' 'kept.lua linguist-generated=false -linguist-vendored'
  local name
  for name in bare valued generated kept; do stage "$name.lua" 'z = 1'; done
  run_slice
  assert_exit 'left out files pass' 0 "$rc"
  assert_eq 'only the files that the repository maintains are checked' \
    $'-top.lua\nkept.lua\nsrc/deep folder/app.lua' "$(LC_ALL=C sort "$work/stylua-files.log")"
  for name in kept -top; do unstage "$name.lua"; done
  unstage 'src/deep folder/app.lua'
  run_slice
  assert_exit 'a commit of left out files alone passes' 0 "$rc"
  assert_file_absent 'StyLua does not start for left out files alone' "$work/stylua-files.log"
  for name in bare valued generated; do unstage "$name.lua"; done
  stage app.lua 'x = 1'
}

check_replaced_globals() {
  local name content
  for name in selene-std.toml {standards-lua,lua51}.{toml,yml,yaml}; do
    stage "$name" 'globals: {}'
    run_slice
    assert_nonzero "a root $name fails" "$rc"
    assert_contains "the message for $name gives the fix" "$out" \
      "$name in the repository root: selene reads it instead of the shared file, so the shared globals can be lost. Fix: move its globals into selene-std.yaml with base: standards-lua, then delete $name. Not a fix: "
    unstage "$name"
    stage selene-std.yaml 'base: standards-lua' 'globals: {}'
    run_slice
    assert_exit "the fix for $name passes" 0 "$rc"
    unstage selene-std.yaml
  done

  for name in selene-std.yaml selene-std.yml; do
    for content in 'base: lua51' 'globals: {}' '  base: standards-lua' 'base: standards-lua-old'; do
      stage "$name" "$content"
      run_slice
      assert_nonzero "$name with only '$content' fails" "$rc"
      assert_contains "the message for '$content' gives the fix" "$out" \
        "$name has no line base: standards-lua, so the shared globals are lost. Fix: make that its top-level base. Not a fix: "
    done
    for content in 'base: standards-lua' "base: 'standards-lua' # shared"; do
      stage "$name" "$content"
      run_slice
      assert_exit "$name with '$content' passes" 0 "$rc"
    done
    unstage "$name"
  done

  stage selene-std.yaml 'base: standards-lua'
  stage selene-std.yml 'base: standards-lua'
  run_slice
  assert_nonzero 'two globals files fail' "$rc"
  assert_contains 'the message for two globals files gives the fix' "$out" \
    'selene reads only selene-std.yml. Fix: move the globals of both into selene-std.yaml with base: standards-lua, then delete selene-std.yml.'
  unstage selene-std.yml
  run_slice
  assert_exit 'the fix for two globals files passes' 0 "$rc"
  unstage selene-std.yaml
}

check_tool_failures() {
  local broken
  for broken in 'exit 0' 'echo stopped; exit 1' "$no_findings; exit 1" "$no_findings; exit 101" \
    'printf "0 errors\n0 warnings\n0 parse errors\n"' \
    'printf "Results:\n1 errors\n0 warnings\n0 parse errors\n"' \
    'printf "Results:\n1 errors\n0 warnings\n1 parse error\n"; exit 1' \
    "$no_findings; echo 'ERROR: lua version lua54 in standard library' >&2"; do
    fake_tool selene "$broken"
    run_slice
    assert_nonzero "selene that runs '$broken' fails" "$rc"
    assert_contains "selene that runs '$broken' has not checked anything" "$out" \
      'selene failed (exit '
  done
  fake_tool selene 'printf "Results:\n0 errors\n0 warnings\n1 parse errors\n"; exit 1'
  run_slice
  assert_nonzero 'a file that only selene cannot parse fails' "$rc"
  assert_contains 'the message for it asks for Lua 5.1 syntax' "$out" \
    'selene cannot parse the files named above. Fix: correct the syntax there.'
  fake_tool selene "$no_findings"
  for broken in 'exit 1' 'echo "thread panicked" >&2; exit 101'; do
    fake_tool stylua "$broken"
    run_slice
    assert_nonzero "StyLua that runs '$broken' fails" "$rc"
    assert_contains "StyLua that runs '$broken' has not checked anything" "$out" 'StyLua failed (exit '
  done
}

check_formatting
check_left_out_files
check_replaced_globals
check_tool_failures

[[ $FAILED -eq 0 ]] || exit 1
