#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in stylua selene; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is installed" \
    "$tool is not on PATH, so the Lua settings are not tested. Fix: install the version that .github/actions/check-lua/action.yml of melodic-software/ci-workflows pins. Not a fix: a skip"
done
[[ $FAILED -eq 0 ]] || exit 1

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"

config="$root/components/lua"
readme="$(<"$config/README.md")"
job=standards-lua

write() {
  printf '%s\n' "${@:2}" >"$consumer/$1"
}

format_twice() {
  write layout.lua "$@"
  stylua --config-path "$config/stylua.toml" -- "$consumer/layout.lua" &&
    stylua --config-path "$config/stylua.toml" -- "$consumer/layout.lua"
  formatted="$(<"$consumer/layout.lua")"
  rm "$consumer/layout.lua"
}

readme_block() {
  awk -v language="$1" '$0 == "```" language { inside = 1; next } /^```$/ { inside = 0 } inside' <<<"$readme"
}

check_layout() {
  local line_of_120
  line_of_120="local total = alpha + $(printf 'x%.0s' {1..98})"
  format_twice "if a then print 'x' end"
  assert_eq 'StyLua adds parentheses, prefers double quotes and keeps a one-line if' 'if a then print("x") end' "$formatted"
  format_twice $'if a then\r' $'\tprint("x")\r' $'\tprint("y")\r' $'end\r'
  assert_eq 'StyLua writes two spaces and LF' $'if a then\n  print("x")\n  print("y")\nend' "$formatted"
  format_twice "$line_of_120"
  assert_eq 'StyLua keeps a line of 120 columns' "$line_of_120" "$formatted"
  format_twice "${line_of_120}x"
  assert_eq 'StyLua wraps a line of 121 columns' $'local total = alpha\n  + '"${line_of_120##* }x" "$formatted"
}

check_hook_formats() {
  local good
  good="$(<"$config/fixtures/good/voyage.lua")"
  local unformatted=('local function voyage(input)'
    'local names, nodes = {}, { { world = input.player, zone = input.zone, cost = 0 }, { world = input.target, zone = input.targetZone, target = true } }'
    "if input.quiet then return nodes end" 'return names, nodes end' '' "print(voyage({player='one', target='two'}))")
  write voyage.lua "${unformatted[@]}"
  stylua --config-path "$config/stylua.toml" -- "$consumer/voyage.lua"
  if [[ "$(<"$consumer/voyage.lua")" == "$good" ]]; then
    fail 'one StyLua run leaves the sample unsettled' 'one run was enough, so the next case proves nothing. Fix: use a sample that needs two runs'
  else
    pass 'one StyLua run leaves the sample unsettled'
  fi
  write voyage.lua "${unformatted[@]}"
  run_job "$job" voyage.lua
  assert_exit 'the hook formats that sample' 0 "$rc"
  assert_eq 'the hook writes the layout of fixtures/good' "$good" "$(<"$consumer/voyage.lua")"
}

check_undefined_variable() {
  local text
  text="$(stated_text standards-lua)"
  assert_contains "$job points to its own line" "$text" 'Do what the standards-lua line above says'
  write host.lua 'print(HostName)'
  expect_job_fails 'an undefined variable' 'host.lua:1:7: error[undefined_variable]: `HostName` is not defined' "$job" host.lua
  assert_contains 'the message says how to declare a global' "$out" \
    'declare a global that the host provides, with its real shape, in selene-std.yaml with base: standards-lua'
  write selene-std.yaml 'base: standards-lua' 'globals:' '  HostName:' '    property: read-only'
  expect_stated_fix_passes 'the global is declared' "$job" host.lua
  rm "$consumer/selene-std.yaml"
}

check_readme_globals() {
  readme_block yaml >"$consumer/selene-std.yaml"
  write host.lua 'HostFrame.Show()' 'function OnHostEvent() end'
  run_job "$job" host.lua
  assert_exit 'the globals in the README are accepted as it says' 0 "$rc"
  write host.lua 'OnHostEvent()'
  expect_job_fails 'a call of a full-write global' 'host.lua:1:1: error[incorrect_standard_library_use]' "$job" host.lua
  write host.lua 'HostFrame.Show(1)'
  expect_job_fails 'a wrong argument count' 'host.lua:1:1: error[incorrect_standard_library_use]' "$job" host.lua
  write host.lua 'HostFrame.Hide()'
  expect_job_fails 'an unknown field' 'host.lua:1:1: error[incorrect_standard_library_use]' "$job" host.lua
  rm "$consumer/selene-std.yaml"
}

check_global_usage() {
  local accessor
  accessor="$(readme_block lua)"
  write accessor.lua "$(sed '/^ *--/d' <<<"$accessor")" '' 'print(host_global("Frame1"))'
  expect_job_fails 'a read of _G' 'accessor.lua:1:41: warning[global_usage]' "$job" accessor.lua
  write accessor.lua "$accessor" '' 'print(host_global("Frame1"))'
  expect_stated_fix_passes 'the accessor in the README' "$job" accessor.lua
  assert_eq 'the policy ratchets accept the category and reason in the README' true "$(
    node --input-type=module -e '
      const [library, sample] = process.argv.slice(1);
      const { scanInlineSuppressions } = await import(library);
      const found = scanInlineSuppressions("accessor.lua", sample);
      console.log(found.length === 1 && found[0].isExplained);
    ' "$root/components/policy-ratchets/lib/suppression-scanner.mjs" "$accessor"
  )"
}

check_syntax() {
  write jump.lua 'goto done' '::done::'
  assert_command_fails 'StyLua rejects goto' stylua --check --config-path "$config/stylua.toml" -- "$consumer/jump.lua"
  assert_contains 'selene rejects goto' \
    "$(cd "$consumer" && selene --color=never --display-style=Quiet --config "$config/selene.toml" -- jump.lua)" 'jump.lua:1:6: error[parse_error]'
  expect_job_fails 'goto' 'jump.lua: error parsing' "$job" jump.lua
  assert_contains 'the message names the Lua 5.1 forms' "$out" 'StyLua cannot parse the files named above. Fix: correct the syntax there. Only Lua 5.1 parses'
  write jump.lua 'print("done")'
  expect_stated_fix_passes 'Lua 5.1 syntax' "$job" jump.lua

  printf '\357\273\277print("marked")\n' >"$consumer/marked.lua"
  expect_job_fails 'a byte order mark' 'marked.lua: error parsing' "$job" marked.lua
  assert_contains 'the message explains the byte order mark' "$out" 'save the file as UTF-8 without one'
  write marked.lua 'print("marked")'
  expect_stated_fix_passes 'no byte order mark' "$job" marked.lua
}

check_tool_failure() {
  write selene-std.yaml 'base: standards-lua' 'lua_versions: [lua54]'
  write clean.lua 'print("clean")'
  expect_job_fails 'a lua_versions entry' 'lua version lua54 in standard library' "$job" clean.lua
  assert_contains 'the message says that nothing was checked' "$out" 'selene failed (exit 0), so the Lua files are not checked. Fix: '
  write selene-std.yaml 'base: standards-lua'
  expect_stated_fix_passes 'no lua_versions' "$job" clean.lua
}

check_cyclomatic_complexity() {
  local lines=() i
  lines+=('local function classify(value)')
  for ((i = 1; i <= 19; i++)); do
    lines+=("  if value == $i then return $i end")
  done
  lines+=('  return 0' 'end' '' 'print(classify(1))')
  write boundary.lua "${lines[@]}"
  run_job "$job" boundary.lua
  assert_exit 'a function at cyclomatic complexity 20 passes' 0 "$rc"

  lines=('local function classify(value)')
  for ((i = 1; i <= 20; i++)); do
    lines+=("  if value == $i then return $i end")
  done
  lines+=('  return 0' 'end' '' 'print(classify(1))')
  write boundary.lua "${lines[@]}"
  expect_job_fails 'a function at cyclomatic complexity 21' 'error[high_cyclomatic_complexity]' "$job" boundary.lua

  lines=('local function classify_low(value)')
  for ((i = 1; i <= 10; i++)); do
    lines+=("  if value == $i then return $i end")
  done
  lines+=('  return 0' 'end' '' 'print(classify_low(1))')
  write boundary.lua "${lines[@]}"
  expect_stated_fix_passes 'splitting the complex function below the cap' "$job" boundary.lua
  rm -f "$consumer/boundary.lua"
}

check_layout
check_hook_formats
check_undefined_variable
check_readme_globals
check_global_usage
check_cyclomatic_complexity
check_syntax
check_tool_failure

[[ $FAILED -eq 0 ]] || exit 1
