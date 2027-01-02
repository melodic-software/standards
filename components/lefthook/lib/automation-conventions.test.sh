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
      "integer": 5,
      "classCMaxLines": 0,
      "emptyString": "",
      "lineBreak": "\n",
      "lineBreaks": ["\n"],
      "allow": ["^# allow-me$", ""],
      "exclude": []
    },
    "badArray": ["ok", {"nested": true}],
    "scalarBranch": "leaf",
    "hyphen-key": { "string-value": "text", "list-value": ["a", "b"] },
    "budget": {
      "whole": 5000,
      "trailing-zero": 5000.0,
      "exponent": 5e3,
      "zero": 0,
      "negative": -1,
      "fraction": 1.5,
      "string": "5000",
      "boolean": true,
      "null": null,
      "list": [5000],
      "object": {}
    },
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
  local shell_bin="$1" path_env="$2" fn="$3" src="$4" key="$5"
  out="$(AUTOMATION_CONVENTIONS_DIR="$helper_dir" PATH="$path_env" "$shell_bin" -c '. "$1" && shift && "$@"' _ "$helper" "$fn" "$src" "$key" <"${6:-/dev/null}" 2>&1)"
  rc=$?
}

assert_prints_nothing() {
  local label="$1" expected="$2"
  assert_exit "$label exits $expected" "$expected" "$rc"
  assert_silent "$label has empty stdout" "$out"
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
  bpath="$work/bin-$backend"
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

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.integer
    assert_exit "$tag: get integer exits 0" 0 "$rc"
    assert_eq "$tag: get integer value" "5" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.classCMaxLines
    assert_exit "$tag: get zero integer exits 0" 0 "$rc"
    assert_eq "$tag: get zero integer value" "0" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.emptyString
    assert_prints_nothing "$tag: get empty string" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.missingKey
    assert_prints_nothing "$tag: get missing key" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.sourceControl
    assert_prints_nothing "$tag: get object" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.sourceControl.worktreeRegenerableFolders
    assert_prints_nothing "$tag: get array" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.scalarBranch.deeper
    assert_prints_nothing "$tag: get through scalar branch" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.constructor
    assert_prints_nothing "$tag: get prototype key" 1

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.sourceControl.worktreeRegenerableFolders
    assert_exit "$tag: list array from file exits 0" 0 "$rc"
    assert_eq "$tag: list array lines" $'dist\nnode_modules\nbin/Debug' "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list - conventions.commentPolicy.allow "$work/automation.json"
    assert_exit "$tag: list array from stdin filters empty string" 0 "$rc"
    assert_eq "$tag: list array filtered lines" "^# allow-me$" "$out"

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.commentPolicy.exclude
    assert_prints_nothing "$tag: list empty array" 0

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" conventions.commentPolicy.lineBreak
    assert_prints_nothing "$tag: get a string of only a line break" 0
    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.commentPolicy.lineBreaks
    assert_prints_nothing "$tag: list an entry of only a line break" 0

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.commentPolicy.missing
    assert_prints_nothing "$tag: list missing key" 1

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.standardsRepository
    assert_prints_nothing "$tag: list scalar key" 1

    run_case "$sh_bin" "$bpath" automation_conventions_list "$work/automation.json" conventions.badArray
    assert_prints_nothing "$tag: list array with object element" 2

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/missing.json" conventions.standardsRepository
    assert_prints_nothing "$tag: missing file" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/linked.json" conventions.standardsRepository
    assert_prints_nothing "$tag: symlinked file" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/empty.json" conventions.standardsRepository
    assert_prints_nothing "$tag: empty file" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get - conventions.standardsRepository "$work/empty.json"
    assert_prints_nothing "$tag: empty stdin" 1

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/broken.json" conventions.standardsRepository
    assert_prints_nothing "$tag: broken JSON" 2

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/multi.json" a
    assert_prints_nothing "$tag: multi-doc JSON" 2

    run_case "$sh_bin" "$bpath" automation_conventions_get "$work/array-root.json" conventions.standardsRepository
    assert_prints_nothing "$tag: array-root JSON" 1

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
get hyphen-key.string-value 0 text
get_line hyphen-key.string-value 0 text
get hyphen-key.missing-key 1
get_positive_integer budget.whole 0 5000
get_positive_integer budget.trailing-zero 0 5000
get_positive_integer budget.exponent 0 5000
get_positive_integer budget.missing-key 1
get_positive_integer missingKey.whole 1
get_positive_integer budget.zero 4
get_positive_integer budget.negative 4
get_positive_integer budget.fraction 4
get_positive_integer budget.string 4
get_positive_integer budget.boolean 4
get_positive_integer budget.null 4
get_positive_integer budget.list 4
get_positive_integer budget.object 4
get_positive_integer nothing.whole 5
get_positive_integer scalarBranch.whole 5
get_positive_integer badArray.whole 5
CASES
    for fn in list list_lines; do
      run_case "$sh_bin" "$bpath" "automation_conventions_$fn" "$work/automation.json" conventions.hyphen-key.list-value
      assert_exit "$tag: $fn of a key with a hyphen exits 0" 0 "$rc"
      assert_eq "$tag: $fn of a key with a hyphen prints each entry" $'a\nb' "$out"
    done
    run_case "$sh_bin" "$bpath" automation_conventions_get_positive_integer - conventions.budget.whole "$work/automation.json"
    assert_eq "$tag: get_positive_integer from stdin" 5000 "$out"
    run_case "$sh_bin" "$bpath" automation_conventions_get_line "$work/byte-order-mark.json" conventions.standardsRepository
    assert_exit "$tag: a byte order mark before the object is accepted" 0 "$rc"
    assert_eq "$tag: the value after a byte order mark" "melodic-software/standards" "$out"
    for not_an_object in empty broken multi array-root; do
      for fn in get_line get_positive_integer; do
        run_case "$sh_bin" "$bpath" "automation_conventions_$fn" "$work/$not_an_object.json" conventions.standardsRepository
        assert_prints_nothing "$tag: $fn from $not_an_object.json" 2
      done
    done

    out="$(AUTOMATION_CONVENTIONS_DIR="$helper_dir" PATH="$bpath" "$sh_bin" -c '. "$1" && shift && automation_conventions_answers "$@"' _ "$helper" "$work/automation.json" \
      get_line:conventions.missingKey get_line:conventions.standardsRepository list_lines:conventions.sourceControl.worktreeRegenerableFolders \
      list_lines:conventions.commentPolicy.exclude get:conventions.forged get_line:conventions.forged get_line:conventions.scalarBranch.lint list:conventions.badArray 2>&1)"
    assert_exit "$tag: several questions about one file exit 0" 0 "$?"
    assert_eq "$tag: each answer has its status, its number of lines and its text" \
      $'1 0\n0 1\nmelodic-software/standards\n0 3\ndist\nnode_modules\nbin/Debug\n0 0\n0 2\na\nb\n4 0\n5 0\n2 0' "$out"

    for bad_path in "" ".conventions" "conventions." "conventions..x" "conventions[0]" "conventions;id"; do
      run_case "$sh_bin" "$bpath" automation_conventions_get "$work/automation.json" "$bad_path"
      assert_prints_nothing "$tag: invalid path '$bad_path'" 2
    done
  done
done

printf '{\n"last": 1 }' >"$work/no-final-newline.json"
for entry in "${shells[@]}"; do
  while read -r name text want; do
    run_case "${entry#*:}" "$empty_dir" automation_conventions_contains "$work/$name.json" "$text"
    assert_prints_nothing "${entry%%:*}: $name.json contains $text, without jq or node" "$want"
  done <<'CASES'
automation "standardsRepository" 0
automation "missingKey" 1
no-final-newline "last" 0
empty "last" 1
missing "last" 1
CASES
done

sh_path="$(command -v sh)"
for fn in automation_conventions_get automation_conventions_list; do
  run_case "$sh_path" "$empty_dir" "$fn" "$work/automation.json" conventions.commentPolicy.allow
  assert_prints_nothing "$fn without jq or node" 3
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
  assert_prints_nothing "a $tool that fails to run" 3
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
for reader in jq:jq node:mjs; do
  program="automation-conventions-query.${reader#*:}"
  reader="${reader%:*}"
  for state in missing empty; do
    rm "$layout/lib/$program"
    [[ "$state" == missing ]] || : >"$layout/lib/$program"
    out="$(from_layout "$both_dir")"
    assert_exit "the other reader reads the file when only $program is $state" 0 "$?"
    assert_eq "the other reader returns the value when only $program is $state" "melodic-software/standards" "$out"
    from_layout "$work/bin-$reader" >/dev/null
    assert_exit "$reader with $program $state exits 3" 3 "$?"
    assert_eq "the reason names the $state $program and how to restore it" \
      "was not read, because $program is missing or empty in $layout/lib. Not a fix: deleting automation.json or its settings. Fix: restore it from Git or run the sync that writes it; for an installed or fetched hook, repeat the install with --force (lefthook install --force for a folder in lefthook-remotes); for an installed plugin, uninstall that plugin and install it again" \
      "$(unread_reason "$layout/lib" "$work/bin-$reader" 3)"
    assert_contains "without AUTOMATION_CONVENTIONS_DIR the reason says where the $state $program belongs" \
      "$(PATH="$work/bin-$reader" "$sh_path" -c '. "$1" && automation_conventions_unread_reason 3' "$layout/guardrails/caller.sh" "$layout/lib/automation-conventions.sh")" \
      "$program is missing or empty beside automation-conventions.sh. Not a fix"
    cp "$helper_dir/$program" "$layout/lib/"
    assert_eq "restoring the $state $program clears that" "melodic-software/standards" "$(from_layout "$work/bin-$reader")"
  done
done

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

[[ $FAILED -eq 0 ]] || exit 1
