#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

helper="$root/components/lefthook/lib/automation-conventions.sh"
helper_dir="$root/components/lefthook/lib"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

cat >"$work/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "standardsRepository": "melodic-software/standards",
    "sourceControl": {
      "subjectPattern": "^(feat|fix): .+",
      "prTitlePattern": "^(feat|fix)(\\(.+\\))?: .+",
      "workspaceEnvironmentDown": false,
      "worktreeRegenerableFolders": ["dist", "node_modules", "bin/Debug"],
      "contentScanExempt": ["fixtures/synthetic.txt", "testdata/sample.env"]
    },
    "commentPolicy": {
      "posture": "necessary",
      "lint": "block",
      "docMaxLines": 5,
      "classCMaxLines": 0,
      "emptyString": "",
      "allow": ["^# allow-me$", ""],
      "exclude": []
    },
    "badArray": ["ok", {"nested": true}],
    "scalarBranch": "leaf",
    "forged": "a\nb",
    "trailingBreak": "block\n",
    "nul": "blo\u0000ck",
    "forgedList": ["a", "b\tc"],
    "nothing": null
  }
}
JSON

printf '' >"$work/empty.json"
printf '{invalid\n' >"$work/broken.json"
printf '{"a":1}\n{"b":2}\n' >"$work/multi.json"
printf '[1, 2, 3]\n' >"$work/array-root.json"
printf '\357\273\277{"conventions":{"standardsRepository":"melodic-software/standards"}}\n' >"$work/byte-order-mark.json"
ln -s "$work/automation.json" "$work/linked.json"

jq_bin="$(command -v jq || true)"
node_bin="$(command -v node || true)"
[[ -n "$jq_bin" ]] || skip_suite "jq is required to run automation-conventions tests"
[[ -n "$node_bin" ]] || skip_suite "node is required to run automation-conventions tests"

jq_only_dir="$work/bin-jq"
node_only_dir="$work/bin-node"
empty_dir="$work/bin-none"
mkdir -p "$jq_only_dir" "$node_only_dir" "$empty_dir"
ln -s "$jq_bin" "$jq_only_dir/jq"
ln -s "$node_bin" "$node_only_dir/node"

run_case() {
  local shell_bin="$1" path_env="$2" fn="$3" src="$4" key="$5" stdin_file="${6:-}"
  if [[ -n "$stdin_file" ]]; then
    out="$(AUTOMATION_CONVENTIONS_DIR="$helper_dir" PATH="$path_env" "$shell_bin" -c '. "$1" && shift && "$@"' _ "$helper" "$fn" "$src" "$key" <"$stdin_file" 2>&1)"
    rc=$?
  else
    out="$(AUTOMATION_CONVENTIONS_DIR="$helper_dir" PATH="$path_env" "$shell_bin" -c '. "$1" && shift && "$@"' _ "$helper" "$fn" "$src" "$key" </dev/null 2>&1)"
    rc=$?
  fi
}

shells=()
seen_realpaths=""
for candidate in sh bash dash; do
  resolved="$(command -v "$candidate" || true)"
  [[ -n "$resolved" ]] || continue
  real_bin="$(readlink -f "$resolved" 2>/dev/null || printf '%s' "$resolved")"
  case ":$seen_realpaths:" in
    *":$real_bin:"*) continue ;;
    *) ;;
  esac
  seen_realpaths="${seen_realpaths:+$seen_realpaths:}$real_bin"
  shells+=("$candidate:$resolved")
done

for backend in jq node; do
  if [[ "$backend" == jq ]]; then
    bpath="$jq_only_dir"
  else
    bpath="$node_only_dir"
  fi
  for entry in "${shells[@]}"; do
    sh_name="${entry%%:*}"
    sh_bin="${entry#*:}"
    tag="$backend/$sh_name"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.standardsRepository
    assert_exit "$tag: get string from file exits 0" 0 "$rc"
    assert_eq "$tag: get string value" "melodic-software/standards" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get - conventions.sourceControl.subjectPattern "$work/automation.json"
    assert_exit "$tag: get string from stdin exits 0" 0 "$rc"
    assert_eq "$tag: get regex value from stdin" "^(feat|fix): .+" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.sourceControl.workspaceEnvironmentDown
    assert_exit "$tag: get boolean false exits 0" 0 "$rc"
    assert_eq "$tag: get boolean false value" "false" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.docMaxLines
    assert_exit "$tag: get integer exits 0" 0 "$rc"
    assert_eq "$tag: get integer value" "5" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.classCMaxLines
    assert_exit "$tag: get zero integer exits 0" 0 "$rc"
    assert_eq "$tag: get zero integer value" "0" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.emptyString
    assert_exit "$tag: get empty string exits 1" 1 "$rc"
    assert_silent "$tag: get empty string has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.missingKey
    assert_exit "$tag: get missing key exits 1" 1 "$rc"
    assert_silent "$tag: get missing key has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.sourceControl
    assert_exit "$tag: get object exits 1" 1 "$rc"
    assert_silent "$tag: get object has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.sourceControl.worktreeRegenerableFolders
    assert_exit "$tag: get array exits 1" 1 "$rc"
    assert_silent "$tag: get array has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.scalarBranch.deeper
    assert_exit "$tag: get through scalar branch exits 1" 1 "$rc"
    assert_silent "$tag: get through scalar branch has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.constructor
    assert_exit "$tag: get prototype key exits 1" 1 "$rc"
    assert_silent "$tag: get prototype key has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.sourceControl.worktreeRegenerableFolders
    assert_exit "$tag: list array from file exits 0" 0 "$rc"
    assert_eq "$tag: list array lines" $'dist\nnode_modules\nbin/Debug' "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list - conventions.commentPolicy.allow "$work/automation.json"
    assert_exit "$tag: list array from stdin filters empty string" 0 "$rc"
    assert_eq "$tag: list array filtered lines" "^# allow-me$" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.commentPolicy.exclude
    assert_exit "$tag: list empty array exits 0" 0 "$rc"
    assert_silent "$tag: list empty array has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.commentPolicy.missing
    assert_exit "$tag: list missing key exits 1" 1 "$rc"
    assert_silent "$tag: list missing key has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.standardsRepository
    assert_exit "$tag: list scalar key exits 1" 1 "$rc"
    assert_silent "$tag: list scalar key has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.badArray
    assert_exit "$tag: list array with object element exits 2" 2 "$rc"
    assert_silent "$tag: list array with object element has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/missing.json" conventions.standardsRepository
    assert_exit "$tag: missing file exits 1" 1 "$rc"
    assert_silent "$tag: missing file has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/linked.json" conventions.standardsRepository
    assert_exit "$tag: symlinked file exits 1" 1 "$rc"
    assert_silent "$tag: symlinked file has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/empty.json" conventions.standardsRepository
    assert_exit "$tag: empty file exits 1" 1 "$rc"
    assert_silent "$tag: empty file has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get - conventions.standardsRepository "$work/empty.json"
    assert_exit "$tag: empty stdin exits 1" 1 "$rc"
    assert_silent "$tag: empty stdin has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/broken.json" conventions.standardsRepository
    assert_exit "$tag: broken JSON exits 2" 2 "$rc"
    assert_silent "$tag: broken JSON has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/multi.json" a
    assert_exit "$tag: multi-doc JSON exits 2" 2 "$rc"
    assert_silent "$tag: multi-doc JSON has empty stdout" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/array-root.json" conventions.standardsRepository
    assert_exit "$tag: array-root JSON exits 1" 1 "$rc"
    assert_silent "$tag: array-root JSON has empty stdout" "$out"

    while read -r fn key want value; do
      run_case "$sh_bin" "$bpath" "automation_conventions_$fn" "$work/automation.json" "conventions.$key"
      assert_exit "$tag: $fn $key" "$want" "$rc"
      assert_eq "$tag: $fn $key prints" "$value" "$out"
    done <<'CASES'
get_line standardsRepository 0 melodic-software/standards
get_line sourceControl.workspaceEnvironmentDown 0 false
get_line missingKey 1
get_line nothing 1
get_line forged 4
get_line trailingBreak 4
get_line nul 4
get_line commentPolicy 4
get_line commentPolicy.allow 4
get_line commentPolicy.emptyString 4
list_lines commentPolicy.allow 0 ^# allow-me$
list_lines commentPolicy.exclude 0
list_lines missingKey 1
list_lines forgedList 4
list_lines badArray 4
list_lines standardsRepository 4
get_line scalarBranch.lint 5
get_line badArray.lint 5
list_lines scalarBranch.allow 5
get_line nothing.lint 1
CASES
    run_case "$sh_bin" "$bpath" automation_conventions_get_line "$work/byte-order-mark.json" conventions.standardsRepository
    assert_exit "$tag: a byte order mark before the object is accepted" 0 "$rc"
    assert_eq "$tag: the value after a byte order mark" "melodic-software/standards" "$out"
    for not_an_object in empty broken multi array-root; do
      run_case "$sh_bin" "$bpath" automation_conventions_get_line "$work/$not_an_object.json" conventions.standardsRepository
      assert_exit "$tag: get_line from $not_an_object.json exits 2" 2 "$rc"
      assert_silent "$tag: get_line from $not_an_object.json has empty stdout" "$out"
    done

    for bad_path in "" ".conventions" "conventions." "conventions..x" "conventions[0]" "conventions;id"; do
      run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" "$bad_path"
      assert_exit "$tag: invalid path '$bad_path' exits 2" 2 "$rc"
      assert_silent "$tag: invalid path '$bad_path' has empty stdout" "$out"
    done
  done
done

sh_path="$(command -v sh)"
for fn in automation_conventions_get automation_conventions_list; do
  run_case "$sh_path" "$empty_dir" "$fn" "$work/automation.json" conventions.commentPolicy.allow
  assert_exit "$fn without jq or node exits 3" 3 "$rc"
  assert_silent "$fn without jq or node has empty stdout" "$out"
done
run_case "$sh_path" "$empty_dir" automation_conventions_get "$work/missing.json" conventions.standardsRepository
assert_exit "a missing file without jq or node exits 1" 1 "$rc"
run_case "$sh_path" "$empty_dir" automation_conventions_get "$work/automation.json" "conventions..x"
assert_exit "an invalid path without jq or node exits 2" 2 "$rc"

unread_reason() {
  AUTOMATION_CONVENTIONS_DIR="$1" PATH="$2" "$sh_path" -c '. "$1" && automation_conventions_unread_reason "$2" "$3"' _ "$1/automation-conventions.sh" "$3" "${4:-}" 2>&1
}
assert_eq "a file that is not JSON gets its own reason" \
  "does not parse. Not a fix: deleting automation.json or its settings. Fix: correct its JSON" "$(unread_reason "$helper_dir" "$jq_only_dir" 2)"
assert_eq "an unusable value gets its own reason, naming the setting" \
  "gives a.b a value that is empty, of the wrong type or has a control character. Not a fix: deleting automation.json or its settings. Fix: correct it in that file" \
  "$(unread_reason "$helper_dir" "$jq_only_dir" 4 a.b)"
assert_contains "a value in the place of an object gets its own reason, naming the setting" \
  "$(unread_reason "$helper_dir" "$jq_only_dir" 5 a.b)" "holds something other than an object where a.b belongs."
out="$(unread_reason "$helper_dir" "$empty_dir" 3)"
assert_contains "the missing tool reason names the cause" "$out" "neither jq nor node is on PATH"
assert_contains "the missing tool reason says what to install" "$out" "Fix: install a working jq (https://jqlang.org/download/) or Node.js (https://nodejs.org/en/download)"
assert_contains "the missing tool reason says what is not a fix" "$out" "Not a fix: deleting automation.json"

for tool in jq node; do
  mkdir "$work/bin-broken-$tool"
  printf '#!%s\necho "No version is set for shim: %s"\nexit 1\n' "$sh_path" "$tool" >"$work/bin-broken-$tool/$tool"
  chmod +x "$work/bin-broken-$tool/$tool"
  run_case "$sh_path" "$work/bin-broken-$tool" automation_conventions_get "$work/automation.json" conventions.standardsRepository
  assert_exit "a $tool that fails to run exits 3" 3 "$rc"
  assert_silent "a $tool that fails to run has empty stdout" "$out"
  assert_contains "the reason names the $tool that failed" "$(unread_reason "$helper_dir" "$work/bin-broken-$tool" 3)" "the $tool on PATH failed to run"
done
for source in "$work/automation.json" -; do
  run_case "$sh_path" "$work/bin-broken-jq:$node_only_dir" automation_conventions_get "$source" conventions.standardsRepository "$work/automation.json"
  assert_exit "node reads $source when jq fails to run" 0 "$rc"
  assert_eq "node returns the value of $source when jq fails to run" "melodic-software/standards" "$out"
done

out="$(cd "$work" && AUTOMATION_CONVENTIONS_DIR="$work" PATH="$jq_only_dir" "$sh_path" -c '. "$1" && automation_conventions_get "$2" "$3"' "$helper" "$helper" "$work/automation.json" conventions.standardsRepository 2>&1)"
assert_exit "a set AUTOMATION_CONVENTIONS_DIR is the only place searched" 3 "$?"
assert_silent "a set AUTOMATION_CONVENTIONS_DIR without the query file has empty stdout" "$out"

out="$(sh -c '. "$1" && automation_conventions_get "$2"' _ "$helper" "$work/automation.json" 2>&1)"
assert_exit "missing key argument exits 2" 2 "$?"
assert_silent "missing key argument has empty stdout" "$out"

caller_script="$work/caller.sh"
cat >"$caller_script" <<'SH'
#!/bin/sh
. "$1"
automation_conventions_get "$2" "$3"
SH
chmod +x "$caller_script"
layout="$work/layout/components/lefthook"
mkdir -p "$layout/lib" "$layout/guardrails"
cp "$helper" "$helper_dir/automation-conventions-query.jq" "$helper_dir/automation-conventions-query.mjs" "$layout/lib/"
cp "$caller_script" "$layout/guardrails/caller.sh"
from_layout() {
  (cd "$work/planted" && PATH="$1" "$sh_path" "$layout/guardrails/caller.sh" \
    "$layout/lib/automation-conventions.sh" "$work/automation.json" conventions.standardsRepository 2>&1)
}
mkdir "$work/planted"
printf '"planted"\n' >"$work/planted/automation-conventions-query.jq"
printf 'console.log("planted");\n' >"$work/planted/automation-conventions-query.mjs"
for backend in jq node; do
  out="$(from_layout "$work/bin-$backend")"
  assert_exit "$backend: the query file is found from the caller's path" 0 "$?"
  assert_eq "$backend: a query file in the working directory is not read" "melodic-software/standards" "$out"
done

both_dir="$work/bin-both"
mkdir "$both_dir"
ln -s "$jq_bin" "$both_dir/jq"
ln -s "$node_bin" "$both_dir/node"
rm "$layout/lib/automation-conventions-query.jq"
out="$(from_layout "$both_dir")"
assert_exit "node reads the file when only the jq program is missing" 0 "$?"
assert_eq "node returns the value when only the jq program is missing" "melodic-software/standards" "$out"
from_layout "$jq_only_dir" >/dev/null
assert_exit "jq without its program exits 3" 3 "$?"

crlf_dir="$work/bin-crlf"
mkdir "$crlf_dir"
cat >"$crlf_dir/jq" <<SH
#!$(command -v bash)
out="\$("$jq_bin" "\$@")" || exit "\$?"
printf '%s\r\n' "\${out//\$'\n'/\$'\r\n'}"
SH
chmod +x "$crlf_dir/jq"
run_case "$sh_path" "$crlf_dir" automation_conventions_get "$work/automation.json" conventions.commentPolicy.lint
assert_eq "a value from a jq that writes CRLF has no carriage return" "block" "$out"
run_case "$sh_path" "$crlf_dir" automation_conventions_list "$work/automation.json" conventions.sourceControl.worktreeRegenerableFolders
assert_eq "a list from a jq that writes CRLF keeps each entry and has no carriage return" $'dist\nnode_modules\nbin/Debug' "$out"

out="$(unread_reason "$layout/lib" "$jq_only_dir" 3)"
assert_contains "the reason names the program that is missing" "$out" "automation-conventions-query.jq is not beside automation-conventions.sh"
assert_contains "the reason says where to copy the program from" "$out" "Fix: copy it there from components/lefthook/lib of melodic-software/standards"
assert_not_contains "the reason does not ask for a tool that is there" "$out" "Fix: install"

[[ $FAILED -eq 0 ]] || exit 1
