#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG STANDARDS_DIR
export GIT_CONFIG_GLOBAL="${GIT_CONFIG_GLOBAL:-/dev/null}" GIT_CONFIG_NOSYSTEM=1

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$HERE/comment-settings.sh"
TEAM="docs/conventions/code-tidying.yaml"
PERSONAL="docs/conventions/code-tidying.local.yaml"
POLICY="docs/conventions/comment-policy.yaml"
POLICY_PERSONAL="docs/conventions/comment-policy.local.yaml"
ORG="docs/conventions/comment-policy.org.yaml"
EVERY="$ORG, $POLICY, $POLICY_PERSONAL, $TEAM or $PERSONAL"
TEAM_ONLY="$ORG, $POLICY or $TEAM"

TMP="$(mktemp -d)" || exit 2
trap 'rm -rf "$TMP"' EXIT

fails=0
check() {
  if [[ "$3" == "$2" ]]; then
    printf 'ok   - %s\n' "$1"
  else
    printf 'FAIL - %s\n  want: %q\n  got:  %q\n' "$1" "$2" "$3" >&2
    fails=$((fails + 1))
  fi
}

repo_with() {
  local d
  d="$(mktemp -d "$TMP/repo.XXXXXX")" || exit 2
  git -C "$d" init -q
  mkdir -p "$d/docs/conventions"
  [[ "$1" != - ]] && printf '%s' "$1" >"$d/$TEAM"
  [[ "$2" != - ]] && printf '%s' "$2" >"$d/$PERSONAL"
  printf '%s\n' "$d"
}

TAB=$'\t'
lines_for() { bash "$SUT" "$1" 2>/dev/null | grep "^$2${TAB}"; }
read_settings() { settings="$(bash "$SUT" "$1" 2>"$TMP/err")"; }
line_of() { grep "^$1$TAB" <<<"$settings"; }
refused_value() {
  printf '%s\tinvalid\t%s\n%s\tunset\tno valid value in %s' "$1" "$2" "$1" "$EVERY"
}
exit_and_count() {
  local pattern="$1" out rc
  shift
  out="$("$@" 2>&1)"
  rc=$?
  printf '%s %s' "$rc" "$(grep -c -- "$pattern" <<<"$out")"
}

repo="$(repo_with - -)" || exit 2
read_settings "$repo"
check 'no files leaves the posture unset' \
  "comment_posture${TAB}unset${TAB}no valid value in $EVERY" "$(line_of comment_posture)"
check 'every key gets a line' '9' "$(bash "$SUT" "$repo" | wc -l | tr -d ' ')"
check 'an unset lint level names the team file only' \
  "comment_lint${TAB}unset${TAB}no valid value in $TEAM_ONLY" "$(line_of comment_lint)"
check 'an unset allow list prints nothing' '' "$(bash "$SUT" --list comment_lint_allow "$repo")"

for level in off report block; do
  repo="$(repo_with "comment_lint: $level"$'\n' -)" || exit 2
  check "the lint level $level is read" "comment_lint${TAB}${level}${TAB}$TEAM" "$(lines_for "$repo" comment_lint)"
done

repo="$(repo_with $'comment_lint: warn\n' -)" || exit 2
check 'a lint level outside off, report and block stops the read, with the levels and the fix' \
  "comment-settings: $TEAM: comment_lint is 'warn', not off, report or block, so no comment setting was read. Fix: write the level that was meant as one of the three. Not a fix: deleting $TEAM, removing the setting, or turning the comment lint off.|4" \
  "$(bash "$SUT" "$repo" 2>&1)|$?"

for level in '' ' ""' ' [block]' $'\n  - block' $'\n  level: block'; do
  repo="$(repo_with "comment_lint:$level"$'\n' -)" || exit 2
  check "comment_lint:$level holds no level, so the read stops" '4 1' \
    "$(exit_and_count "^comment-settings: $TEAM: comment_lint is empty, a list or a map, not off, report or block" bash "$SUT" "$repo")"
  check "comment_lint:$level gives way to a repair of the level" "comment_lint${TAB}report${TAB}$TEAM" \
    "$(COMMENT_LEVEL_REPAIR=report lines_for "$repo" comment_lint)"
done
for file in $'comment_lint: block\ncomment_lint: block\n|is set 2 times' $'comment_lint: "block\n|but does not parse'; do
  repo="$(repo_with "${file%|*}" -)" || exit 2
  check "a file whose comment_lint ${file##*|} stops the read" '4 1' \
    "$(exit_and_count "^comment-settings: $TEAM: .*comment_lint ${file##*|}.* Fix: .* Not a fix: " bash "$SUT" "$repo")"
  check "a file whose comment_lint ${file##*|} gives way to a repair of the level" "comment_lint${TAB}report${TAB}$TEAM" \
    "$(COMMENT_LEVEL_REPAIR=report lines_for "$repo" comment_lint)"
done
repo="$(repo_with $'comment_lint: block\n' -)" || exit 2
check 'a repair of the level leaves a known level alone' "comment_lint${TAB}block${TAB}$TEAM" \
  "$(COMMENT_LEVEL_REPAIR=off lines_for "$repo" comment_lint)"

repo="$(repo_with $'class_c_max_lines: 5\n\ncomment_lint: {level: block}\n' -)" || exit 2
check 'a level in a file that does not parse is refused with the line, the reason and the accepted form' \
  "comment-settings: $TEAM: the file sets comment_lint but does not parse at line 3: flow mapping ({...}) is outside the subset; use block style, so no comment setting was read. Fix: correct line 3, and write the file in UTF-8 without a byte order mark and in block style, with each key once, each value on one line, a value that holds \\ or ': ' in single quotes, and no {...}, anchor, tag or ---, and keep the values that were meant. Not a fix: deleting $TEAM, removing the setting, or turning the comment lint off.|4" \
  "$(bash "$SUT" "$repo" 2>&1)|$?"
printf 'class_c_max_lines: 5\n\ncomment_lint: block\n' >"$repo/$TEAM"
check 'the accepted form that the refusal names clears it' "comment_lint${TAB}block${TAB}$TEAM" "$(lines_for "$repo" comment_lint)"

repo="$(repo_with $'comment_lint: block\ncomment_lint_allow:\n  - "^\\d+"\n' -)" || exit 2
check 'a backslash in double quotes is refused with its line and the single quotes that clear it' '1' \
  "$(bash "$SUT" "$repo" 2>&1 | grep -c "at line 3: unsupported escape .* Fix: correct line 3, .* in single quotes")"
printf 'comment_lint: block\ncomment_lint_allow:\n  - '\''^\\d+'\''\n' >"$repo/$TEAM"
check 'the single quotes that the refusal names clear it' '^\d+' "$(bash "$SUT" --list comment_lint_allow "$repo")"

without_parser="$TMP/without-parser"
mkdir "$without_parser"
cp "$SUT" "$HERE/resolve-convention-home.sh" "$without_parser"
check 'a missing parser is not blamed on the settings file' '4 1' \
  "$(exit_and_count "awk did not run yaml-subset.awk.* Fix: install awk, and copy comment-settings.sh and yaml-subset.awk from one commit" bash "$without_parser/comment-settings.sh" "$repo")"

repo="$(repo_with $'comment_lint: report\n' $'comment_lint: off\n')" || exit 2
check 'a personal override cannot change the lint level' \
  "comment_lint${TAB}report${TAB}$TEAM" "$(lines_for "$repo" comment_lint)"

repo="$(repo_with $'comment_lint_allow:\n  - "^test-scope:"\n  - \'^shellcheck \'\n' $'comment_lint_allow:\n  - "^personal"\n')" || exit 2
check 'the allow list is read from the team file, one item per line' \
  '^test-scope:'$'\n''^shellcheck ' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'the allow list is no key line' '' "$(lines_for "$repo" comment_lint_allow)"

repo="$(repo_with $'comment_lint_exclude:\n  - "vendor/**"\n' $'comment_lint_exclude:\n  - "mine/**"\n')" || exit 2
check 'the exclude list is read from the team file only' 'vendor/**' "$(bash "$SUT" --list comment_lint_exclude "$repo")"
repo="$(repo_with $'comment_lint_keep_opening:\n  - "evals/*/scaffold.sh"\n' $'comment_lint_keep_opening:\n  - "**"\n')" || exit 2
check 'the keep-opening list is read from the team file only' 'evals/*/scaffold.sh' "$(bash "$SUT" --list comment_lint_keep_opening "$repo")"

repo="$(repo_with $'comment_lint_allow:\n  - a\ncomment_lint_allow:\n  - b\n' -)" || exit 2
check 'an allow list in a file that does not parse is empty' '' "$(bash "$SUT" --list comment_lint_allow "$repo" 2>/dev/null)"
bash "$SUT" --list comment_posture "$repo" >/dev/null 2>&1
check '--list with a key that is no list is a usage error' '2' "$?"
check '--help prints the usage' '1' "$(bash "$SUT" --help | grep -c '^Usage: comment-settings.sh')"

installed="$(mktemp -d "$TMP/installed.XXXXXX")" || exit 2
cp "$SUT" "$HERE/../lib/yaml-subset.awk" "$HERE/resolve-convention-home.sh" "$installed/"
repo="$(repo_with $'comment_lint: block\n' -)" || exit 2
check 'an installed copy finds its lib beside itself' \
  "comment_lint${TAB}block${TAB}$TEAM" "$(bash "$installed/comment-settings.sh" "$repo" | grep "^comment_lint${TAB}")"

repo="$(repo_with $'comment_posture: necessary\ncomment_edit_scope: files\n' -)" || exit 2
read_settings "$repo"
check 'the team posture is read' "comment_posture${TAB}necessary${TAB}$TEAM" "$(line_of comment_posture)"
check 'the team edit scope is read' "comment_edit_scope${TAB}files${TAB}$TEAM" "$(line_of comment_edit_scope)"

repo="$(repo_with $'comment_posture: necessary\n' $'comment_posture: explanatory\n')" || exit 2
check 'the personal override beats the team file' \
  "comment_posture${TAB}explanatory${TAB}$PERSONAL" "$(lines_for "$repo" comment_posture)"

repo="$(repo_with $'comment_posture: necessary\n' $'comment_posture: strip\n')" || exit 2
check 'an invalid personal override is named and the team value stands' \
  "comment_posture${TAB}invalid${TAB}$PERSONAL: strip"$'\n'"comment_posture${TAB}necessary${TAB}$TEAM" \
  "$(lines_for "$repo" comment_posture)"

for legacy in strict balanced conservative aggressive; do
  repo="$(repo_with "comment_posture: $legacy"$'\n' -)" || exit 2
  check "the old posture $legacy is passed on as written" \
    "comment_posture${TAB}${legacy}${TAB}$TEAM" "$(lines_for "$repo" comment_posture)"
done

repo="$(repo_with $'class_c_max_lines: 41\n' -)" || exit 2
check 'a line budget above 40 is invalid' \
  "$(refused_value class_c_max_lines "$TEAM: 41")" \
  "$(lines_for "$repo" class_c_max_lines)"

repo="$(repo_with $'class_c_max_lines: 3\nencode_constraints_unattended: true\n' -)" || exit 2
read_settings "$repo"
check 'a line budget of 3 is read' "class_c_max_lines${TAB}3${TAB}$TEAM" "$(line_of class_c_max_lines)"
check 'the encode pre-approval is read' \
  "encode_constraints_unattended${TAB}true${TAB}$TEAM" "$(line_of encode_constraints_unattended)"

repo="$(repo_with $'comment_posture: none\ncomment_posture: necessary\n' -)" || exit 2
check 'a key set twice is invalid' \
  "$(refused_value comment_posture "$TEAM: set 2 times")" \
  "$(lines_for "$repo" comment_posture)"

repo="$(repo_with $'comment_keep_list: default\n' -)" || exit 2
check 'the shipped keep list is selectable' \
  "comment_keep_list${TAB}default${TAB}$TEAM" "$(lines_for "$repo" comment_keep_list)"

repo="$(repo_with - $'comment_keep_list: docs/comment-keeps.md\n')" || exit 2
check 'a keep-list path naming no file is invalid' \
  "$(refused_value comment_keep_list "$PERSONAL: docs/comment-keeps.md")" \
  "$(lines_for "$repo" comment_keep_list)"
printf -- '- a comment naming the vendor limit it works within\n' >"$repo/docs/comment-keeps.md"
check 'a keep-list path naming a repository file is read' \
  "comment_keep_list${TAB}docs/comment-keeps.md${TAB}$PERSONAL" "$(lines_for "$repo" comment_keep_list)"

for escape in /etc/passwd ../outside.md docs/../../outside.md; do
  repo="$(repo_with "comment_keep_list: $escape"$'\n' -)" || exit 2
  printf 'x\n' >"$repo/../outside.md"
  check "the keep-list path $escape outside the repository is invalid" \
    "$(refused_value comment_keep_list "$TEAM: $escape")" \
    "$(lines_for "$repo" comment_keep_list)"
done

repo="$(repo_with $'comment_keep_list: docs/keeps.md\n' -)" || exit 2
printf 'x\n' >"$TMP/outside.md"
ln -s "$TMP/outside.md" "$repo/docs/keeps.md"
check 'a keep-list path that is a symlink is invalid' \
  "$(refused_value comment_keep_list "$TEAM: docs/keeps.md")" \
  "$(lines_for "$repo" comment_keep_list)"

repo="$(repo_with $'comment_keep_list: linked/keeps.md\n' -)" || exit 2
mkdir -p "$TMP/outside-dir"
printf 'x\n' >"$TMP/outside-dir/keeps.md"
ln -s "$TMP/outside-dir" "$repo/linked"
check 'a keep-list path through a symlinked directory is invalid' \
  "$(refused_value comment_keep_list "$TEAM: linked/keeps.md")" \
  "$(lines_for "$repo" comment_keep_list)"

keep_list_in() { (cd "$1" && bash "$SUT" --keep-list "$2" 2>/dev/null); }
repo="$(repo_with - -)" || exit 2
printf -- '- a unit annotation\n' >"$repo/docs/comment-keeps.md"
check 'a userConfig keep-list path naming a repository file is read' \
  "comment_keep_list${TAB}docs/comment-keeps.md${TAB}userConfig" "$(keep_list_in "$repo/docs" docs/comment-keeps.md)"
check 'a userConfig keep-list path outside the repository is invalid' \
  "comment_keep_list${TAB}invalid${TAB}userConfig: ../outside.md" "$(keep_list_in "$repo" ../outside.md)"
ln -s "$TMP/outside.md" "$repo/docs/linked.md"
check 'a userConfig keep-list path that is a symlink is invalid' \
  "comment_keep_list${TAB}invalid${TAB}userConfig: docs/linked.md" "$(keep_list_in "$repo" docs/linked.md)"
plain="$(mktemp -d "$TMP/plain.XXXXXX")" || exit 2
check 'a userConfig keep-list check outside a git working tree is invalid' \
  "comment_keep_list${TAB}invalid${TAB}userConfig: docs/comment-keeps.md (not in a git working tree)" \
  "$(keep_list_in "$plain" docs/comment-keeps.md)"
bash "$SUT" --keep-list >/dev/null 2>&1
check '--keep-list without a value is a usage error' '2' "$?"

policy_repo() {
  local d
  d="$(repo_with "$1" "$2")" || exit 2
  [[ "$3" != - ]] && printf '%s' "$3" >"$d/$POLICY"
  [[ "$4" != - ]] && printf '%s' "$4" >"$d/$POLICY_PERSONAL"
  printf '%s\n' "$d"
}

stderr_for() { { bash "$SUT" "$@" >/dev/null; } 2>&1; }

repo="$(policy_repo - - $'comment_posture: none\ncomment_lint: block\ncomment_lint_allow:\n  - "^new"\nclass_c_max_lines: 5\ncomment_keep_list: default\n' $'comment_posture: explanatory\n')" || exit 2
check 'comment-policy.yaml alone supplies the lint level' \
  "comment_lint${TAB}block${TAB}$POLICY" "$(lines_for "$repo" comment_lint)"
for bom_file in $'comment_lint: block\n' $'# why\ncomment_lint: block\n' $'  comment_lint: block\n'; do
  bom_repo="$(policy_repo $'comment_lint: off\n' - $'\xef\xbb\xbf'"$bom_file" -)" || exit 2
  check "a byte order mark hides no root key: ${bom_file%$'\n'}" \
    "comment_lint${TAB}block${TAB}$POLICY" "$(lines_for "$bom_repo" comment_lint)"
done
hidden_repo="$(policy_repo - - $'comment_lint: block\n' -)" || exit 2
chmod 000 "$hidden_repo/$POLICY"
if [[ ! -r "$hidden_repo/$POLICY" ]]; then
  check 'a comment-policy.yaml that cannot be read is refused with the fix' '1' \
    "$(bash "$SUT" "$hidden_repo" 2>&1 | grep -c "^comment-settings: $POLICY: the file names comment_lint but cannot be read by this user, .* Fix: give this user read access to it")"
fi
for hidden in '{comment_lint: block}' $'\xef\xbb\xbf\xef\xbb\xbfcomment_lint: block' \
  $'\xef\xbb\xbf\tcomment_lint: block' $'comment_posture: necessary\n{comment_lint: block}' \
  $'comment_posture: necessary\ncomment_lint block'; do
  hidden_repo="$(policy_repo $'comment_lint: off\n' - "$hidden"$'\n' -)" || exit 2
  check "a comment-policy.yaml that hides its keys is refused: $(printf %q "$hidden")" '4 1' \
    "$(exit_and_count "^comment-settings: $POLICY: the file names comment_lint but does not parse at line [12]: .* Fix: correct line [12], .* Not a fix: " bash "$SUT" "$hidden_repo")"
  check "its lists are refused with it: $(printf %q "$hidden")" 4 \
    "$(
      bash "$SUT" --list comment_lint_allow "$hidden_repo" >/dev/null 2>&1
      echo "$?"
    )"
  check "a repair of the level reads it: $(printf %q "$hidden")" "comment_lint${TAB}report${TAB}$POLICY" \
    "$(COMMENT_LEVEL_REPAIR=report lines_for "$hidden_repo" comment_lint)"
done
byte_tr="$TMP/byte-tr"
mkdir "$byte_tr"
cat >"$byte_tr/tr" <<EOF
#!/bin/sh
[ "\${LC_ALL:-}" = C ] && exec $(command -v tr) "\$@"
echo 'tr: Illegal byte sequence' >&2
exit 1
EOF
chmod +x "$byte_tr/tr"
hidden_repo="$(policy_repo $'comment_lint: off\n' - $'# \xe9\n{comment_lint: block}\n' -)" || exit 2
check 'a hidden level after a byte that is not UTF-8 is refused under a tr that stops at such a byte' 4 \
  "$(
    LC_ALL='' PATH="$byte_tr:$PATH" bash "$SUT" "$hidden_repo" >/dev/null 2>&1
    echo "$?"
  )"
for broken in '{comment_posture: none}' $'# comment_lint: set by the organization\n{comment_posture: none}' \
  $'comment_posture: none\ncomment_lint_allow:\n  - a\ncomment_lint_allow:\n  - b' \
  $'comment_posture: none\ncomment_lint_exclude:\n\t- a'; do
  hidden_repo="$(policy_repo $'comment_lint: report\n' - "$broken"$'\n' -)" || exit 2
  check "a comment-policy.yaml that does not parse and names no level leaves the level and reports only its own keys: $(printf %q "$broken")" \
    "0|comment_posture|comment_lint${TAB}report${TAB}$TEAM" \
    "$(
      bash "$SUT" "$hidden_repo" >"$TMP/out" 2>/dev/null
      echo "$?|$(grep "${TAB}invalid${TAB}" "$TMP/out" | cut -f 1)|$(grep "^comment_lint${TAB}" "$TMP/out")"
    )"
done
hidden_repo="$(policy_repo $'comment_posture: explanatory\n' - - '{comment_posture: none}')" || exit 2
check 'a comment-policy.local.yaml that hides its keys is named with the line and the reason' \
  "comment_posture${TAB}invalid${TAB}$POLICY_PERSONAL: does not parse at line 1: expected \`key: value\`"$'\n'"comment_posture${TAB}explanatory${TAB}$TEAM" \
  "$(lines_for "$hidden_repo" comment_posture)"
keyless_repo="$(repo_with - -)" || exit 2
for keyless in "$POLICY" "$POLICY_PERSONAL"; do
  printf 'no key here\n' >"$keyless_repo/$keyless"
  check "a $keyless that does not parse and names no policy key is named once, with the line and the fix" '1 1 0' \
    "$(
      bash "$SUT" "$keyless_repo" >"$TMP/out" 2>"$TMP/err"
      echo "$(wc -l <"$TMP/err" | tr -d ' ') $(grep -c "none of the settings in $keyless were read: it does not parse at line 1: .* Fix: correct line 1, .* Not a fix: " "$TMP/err") $(grep -c "${TAB}invalid${TAB}" "$TMP/out")"
    )"
  rm "$keyless_repo/$keyless"
done
bom_repo="$(policy_repo - - $'\xef\xbb\xbfcomment_lint: warn\n' -)" || exit 2
read_settings "$repo"
check 'an unknown level behind a byte order mark is refused' '4 1' \
  "$(exit_and_count "^comment-settings: $POLICY: comment_lint is 'warn'" bash "$SUT" "$bom_repo")"
check 'comment-policy.yaml alone supplies the allow list' '^new' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'comment-policy.yaml alone supplies the line budget' \
  "class_c_max_lines${TAB}5${TAB}$POLICY" "$(line_of class_c_max_lines)"
check 'comment-policy.yaml alone supplies the keep list' \
  "comment_keep_list${TAB}default${TAB}$POLICY" "$(line_of comment_keep_list)"
check 'comment-policy.local.yaml supplies the personal posture' \
  "comment_posture${TAB}explanatory${TAB}$POLICY_PERSONAL" "$(line_of comment_posture)"
check 'comment-policy files alone print no warning' '' "$(<"$TMP/err")"

repo="$(policy_repo $'comment_posture: necessary\ncomment_lint_allow:\n  - "^old"\nclass_c_max_lines: 3\n' $'comment_posture: none\n' $'comment_lint: block\n' -)" || exit 2
read_settings "$repo"
check 'a key comment-policy.yaml sets is read from it beside a fallback key' \
  "comment_lint${TAB}block${TAB}$POLICY" "$(line_of comment_lint)"
check 'a line budget comment-policy.yaml lacks falls back to code-tidying.yaml' \
  "class_c_max_lines${TAB}3${TAB}$TEAM" "$(line_of class_c_max_lines)"
check 'an allow list comment-policy.yaml lacks falls back to code-tidying.yaml' '^old' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'a personal posture comment-policy.local.yaml lacks falls back to code-tidying.local.yaml' \
  "comment_posture${TAB}none${TAB}$PERSONAL" "$(line_of comment_posture)"

repo="$(policy_repo - - $'# lead\n\n  comment_lint: block\n  comment_lint_allow:\n    - "^new"\n' -)" || exit 2
check 'an indented root mapping in comment-policy.yaml is read' \
  "comment_lint${TAB}block${TAB}$POLICY" "$(lines_for "$repo" comment_lint)"
check 'an indented root list in comment-policy.yaml is read' '^new' "$(bash "$SUT" --list comment_lint_allow "$repo")"

repo="$(policy_repo $'comment_lint: report\n' - $'nested:\n  comment_lint: block\n' -)" || exit 2
check 'a nested key in comment-policy.yaml is not a root key' \
  "comment_lint${TAB}report${TAB}$TEAM" "$(lines_for "$repo" comment_lint)"

repo="$(policy_repo $'comment_posture: necessary\n' - $'comment_lint: report\n' -)" || exit 2
check 'the team posture falls back to code-tidying.yaml' \
  "comment_posture${TAB}necessary${TAB}$TEAM" "$(lines_for "$repo" comment_posture)"

repo="$(policy_repo $'comment_posture: explanatory\ncomment_lint: report\ncomment_lint_allow:\n  - "^old"\nclass_c_max_lines: 3\n' $'comment_posture: necessary\n' $'comment_posture: none\ncomment_lint: block\ncomment_lint_allow:\n  - "^new"\nclass_c_max_lines: 9\n' $'comment_posture: auto\n')" || exit 2
read_settings "$repo"
check 'comment-policy.local.yaml beats code-tidying.local.yaml' \
  "comment_posture${TAB}auto${TAB}$POLICY_PERSONAL" "$(line_of comment_posture)"
check 'comment-policy.yaml beats code-tidying.yaml for the lint level' \
  "comment_lint${TAB}block${TAB}$POLICY" "$(line_of comment_lint)"
check 'comment-policy.yaml beats code-tidying.yaml for the allow list' '^new' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'comment-policy.yaml beats code-tidying.yaml for the line budget' \
  "class_c_max_lines${TAB}9${TAB}$POLICY" "$(line_of class_c_max_lines)"

repo="$(policy_repo - $'comment_posture: explanatory\n' $'comment_posture: necessary\n' -)" || exit 2
check 'a personal posture in code-tidying.local.yaml beats a team posture in comment-policy.yaml' \
  "comment_posture${TAB}explanatory${TAB}$PERSONAL" "$(lines_for "$repo" comment_posture)"

repo="$(policy_repo $'comment_posture: necessary\n' - $'comment_posture: strip\n' -)" || exit 2
check 'an invalid comment-policy.yaml value is named and does not fall back' \
  "$(refused_value comment_posture "$POLICY: strip")" \
  "$(lines_for "$repo" comment_posture)"

repo="$(policy_repo - $'comment_lint: off\ncomment_lint_allow:\n  - "^personal"\n' $'comment_lint: report\n' $'comment_lint: off\ncomment_lint_allow:\n  - "^personal"\n')" || exit 2
check 'comment-policy.local.yaml cannot change the lint level' \
  "comment_lint${TAB}report${TAB}$POLICY" "$(lines_for "$repo" comment_lint)"
check 'no personal file supplies the allow list' '' "$(bash "$SUT" --list comment_lint_allow "$repo")"

repo="$(policy_repo $'comment_edit_scope: files\n' $'comment_edit_scope: diff\n' $'comment_edit_scope: diff\n' $'comment_edit_scope: files\n')" || exit 2
check 'the edit scope is read from code-tidying files only' \
  "comment_edit_scope${TAB}diff${TAB}$PERSONAL" "$(lines_for "$repo" comment_edit_scope)"
repo="$(policy_repo $'comment_edit_scope: files\n' - $'comment_edit_scope: diff\n' -)" || exit 2
check 'the edit scope in comment-policy.yaml is not read' \
  "comment_edit_scope${TAB}files${TAB}$TEAM" "$(lines_for "$repo" comment_edit_scope)"

repo="$(policy_repo $'comment_posture: necessary\ncomment_lint: block\ncomment_edit_scope: files\n' $'class_c_max_lines: 4\ncomment_edit_scope: diff\n' $'comment_lint: block\n' -)" || exit 2
check 'each code-tidying file that sets a policy key is named on stderr, read or shadowed' \
  "comment-settings: $TEAM sets comment_posture, comment_lint; move them to $POLICY"$'\n'"comment-settings: $PERSONAL sets class_c_max_lines; move them to $POLICY_PERSONAL" \
  "$(stderr_for "$repo")"
check 'the warning leaves the key lines unchanged' '9' "$(bash "$SUT" "$repo" 2>/dev/null | wc -l | tr -d ' ')"
check 'a list read prints no warning' '' "$(stderr_for --list comment_lint_allow "$repo")"
repo="$(policy_repo $'comment_edit_scope: files\n' - $'comment_lint: block\n' -)" || exit 2
check 'a code-tidying file with no policy key prints no warning' '' "$(stderr_for "$repo")"
repo="$(policy_repo - $'comment_lint: off\ncomment_lint_exclude:\n  - "vendor/**"\nclass_c_max_lines: 4\n' $'comment_lint: report\n' -)" || exit 2
read_settings "$repo"
check 'a team-only key in code-tidying.local.yaml is named to delete, not to move' \
  "comment-settings: $PERSONAL sets class_c_max_lines; move them to $POLICY_PERSONAL"$'\n'"comment-settings: $PERSONAL sets comment_lint, comment_lint_exclude, read from the team layer only; delete them" \
  "$(<"$TMP/err")"
check 'the lint level a personal file sets is not read' \
  "comment_lint${TAB}report${TAB}$POLICY" "$(line_of comment_lint)"

check '--files names the opt-in file, then the policy layer files, in read order' \
  $'source-control.yaml\ncomment-policy.org.yaml\ncomment-policy.yaml\ncode-tidying.yaml\ncomment-policy.local.yaml\ncode-tidying.local.yaml' "$(bash "$SUT" --files)"
bash "$SUT" --files "$repo" >/dev/null 2>&1
check '--files with a directory is a usage error' '2' "$?"

org_repo() {
  local d
  d="$(policy_repo "$2" - "$3" -)" || exit 2
  [[ "$1" != - ]] && printf '%s' "$1" >"$d/$ORG"
  printf '%s\n' "$d"
}

repo="$(org_repo $'comment_posture: necessary\ncomment_lint: block\ncomment_lint_allow:\n  - "^org"\nclass_c_max_lines: 6\n' - -)" || exit 2
read_settings "$repo"
check 'the org file alone supplies the lint level' "comment_lint${TAB}block${TAB}$ORG" "$(line_of comment_lint)"
check 'the org file alone supplies the posture' "comment_posture${TAB}necessary${TAB}$ORG" "$(line_of comment_posture)"
check 'the org file alone supplies the line budget' "class_c_max_lines${TAB}6${TAB}$ORG" "$(line_of class_c_max_lines)"
check 'the org file alone supplies the allow list' '^org' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'the org file alone prints no warning' '' "$(<"$TMP/err")"

repo="$(org_repo $'comment_lint_allow:\n  - "^org"\n  - "^both"\ncomment_lint_exclude:\n  - "vendor/**"\n' - $'comment_lint_allow:\n  - "^both"\n  - "^team"\n')" || exit 2
check 'an allow list is the org items, then the team items, each once' \
  '^org'$'\n''^both'$'\n''^team' "$(bash "$SUT" --list comment_lint_allow "$repo")"
check 'an org list the team file lacks is read' 'vendor/**' "$(bash "$SUT" --list comment_lint_exclude "$repo")"
repo="$(org_repo $'comment_lint_allow:\n  - "^org"\n' $'comment_lint_allow:\n  - "^legacy"\n' -)" || exit 2
check 'the list union takes a team list from the code-tidying.yaml fallback' \
  '^org'$'\n''^legacy' "$(bash "$SUT" --list comment_lint_allow "$repo" 2>/dev/null)"
repo="$(org_repo $'comment_lint_allow:\n  - a\ncomment_lint_allow:\n  - b\n' - $'comment_lint_allow:\n  - "^team"\n')" || exit 2
check 'an org file that does not parse adds no list items' '^team' "$(bash "$SUT" --list comment_lint_allow "$repo" 2>/dev/null)"
DUPLICATE_ALLOW="does not parse at line 3: duplicate key \`comment_lint_allow\` (first at line 1). Fix: correct line 3, and write the file in UTF-8 without a byte order mark and in block style, with each key once, each value on one line, a value that holds \\ or ': ' in single quotes, and no {...}, anchor, tag or ---, and keep the values that were meant. Not a fix: deleting the file or its entries"
check 'an org file that does not parse is named with the line, the reason and the fix' \
  "comment-settings: comment_lint_allow read as empty: $ORG $DUPLICATE_ALLOW" "$(stderr_for --list comment_lint_allow "$repo")"

repo="$(org_repo $'comment_posture: explanatory\ncomment_lint: report\nclass_c_max_lines: 6\n' - $'comment_posture: none\ncomment_lint: block\nclass_c_max_lines: 2\n')" || exit 2
read_settings "$repo"
check 'a team file may tighten the org lint level' "comment_lint${TAB}block${TAB}$POLICY" "$(line_of comment_lint)"
check 'a team file may tighten the org posture' "comment_posture${TAB}none${TAB}$POLICY" "$(line_of comment_posture)"
check 'a team line budget beats the org one' "class_c_max_lines${TAB}2${TAB}$POLICY" "$(line_of class_c_max_lines)"
check 'a tightening team file prints no warning' '' "$(<"$TMP/err")"

repo="$(org_repo $'comment_posture: necessary\ncomment_lint: block\n' - $'comment_posture: explanatory\ncomment_lint: off\n')" || exit 2
read_settings "$repo"
check 'a looser team lint level leaves the org value' "comment_lint${TAB}block${TAB}$ORG" "$(line_of comment_lint)"
check 'a looser team posture leaves the org value' "comment_posture${TAB}necessary${TAB}$ORG" "$(line_of comment_posture)"
check 'each looser team value is named on stderr' \
  "comment-settings: $POLICY sets comment_posture: explanatory, looser than necessary in $ORG; necessary stands"$'\n'"comment-settings: $POLICY sets comment_lint: off, looser than block in $ORG; block stands" \
  "$(<"$TMP/err")"
repo="$(org_repo $'comment_lint: block\n' $'comment_lint: report\n' -)" || exit 2
check 'a looser lint level in the code-tidying.yaml fallback leaves the org value' \
  "comment_lint${TAB}block${TAB}$ORG" "$(lines_for "$repo" comment_lint)"
repo="$(org_repo $'comment_posture: none\n' - $'comment_posture: aggressive\n')" || exit 2
check 'a deprecated posture is ranked by the posture it reads as' \
  "comment_posture${TAB}none${TAB}$ORG" "$(lines_for "$repo" comment_posture)"
repo="$(org_repo $'comment_posture: necessary\n' - $'comment_posture: auto\n')" || exit 2
check 'a team posture as strict as the org one is read' "comment_posture${TAB}auto${TAB}$POLICY" "$(lines_for "$repo" comment_posture)"

repo="$(org_repo $'doc_scope: public\ndoc_max_lines: 5\n' - $'doc_scope: none\ndoc_max_lines: 3\n')" || exit 2
read_settings "$repo"
check 'a team file may tighten the org doc scope' "doc_scope${TAB}none${TAB}$POLICY" "$(line_of doc_scope)"
check 'a team file may lower the org doc limit' "doc_max_lines${TAB}3${TAB}$POLICY" "$(line_of doc_max_lines)"
repo="$(org_repo $'doc_scope: public\ndoc_max_lines: 5\n' - $'doc_scope: all\ndoc_max_lines: 10\n')" || exit 2
read_settings "$repo"
check 'a looser team doc scope leaves the org value' "doc_scope${TAB}public${TAB}$ORG" "$(line_of doc_scope)"
check 'a higher team doc limit leaves the org value' "doc_max_lines${TAB}5${TAB}$ORG" "$(line_of doc_max_lines)"
check 'each looser team doc value is named on stderr' \
  "comment-settings: $POLICY sets doc_scope: all, looser than public in $ORG; public stands"$'\n'"comment-settings: $POLICY sets doc_max_lines: 10, looser than 5 in $ORG; 5 stands" \
  "$(<"$TMP/err")"
printf 'doc_scope: all\ndoc_max_lines: 40\n' >"$repo/$POLICY_PERSONAL"
read_settings "$repo"
check 'no personal file changes the org doc scope' "doc_scope${TAB}public${TAB}$ORG" "$(line_of doc_scope)"
check 'no personal file changes the org doc limit' "doc_max_lines${TAB}5${TAB}$ORG" "$(line_of doc_max_lines)"
repo="$(org_repo $'doc_scope: some\ndoc_max_lines: 0\n' - -)" || exit 2
read_settings "$repo"
check 'an unknown doc scope is invalid' "doc_scope${TAB}invalid${TAB}$ORG: some" "$(line_of doc_scope | head -n 1)"
check 'a doc limit of zero is invalid' "doc_max_lines${TAB}invalid${TAB}$ORG: 0" "$(line_of doc_max_lines | head -n 1)"

repo="$(org_repo $'comment_posture: none\ncomment_lint: block\n' $'comment_lint: off\n' -)" || exit 2
printf 'comment_posture: explanatory\ncomment_lint: off\n' >"$repo/$POLICY_PERSONAL"
read_settings "$repo"
check 'a personal posture still beats the org posture' \
  "comment_posture${TAB}explanatory${TAB}$POLICY_PERSONAL" "$(line_of comment_posture)"
check 'no personal file changes the org lint level' "comment_lint${TAB}block${TAB}$ORG" "$(line_of comment_lint)"

repo="$(org_repo $'comment_lint: loud\n' - $'comment_lint: report\n')" || exit 2
check 'an unknown org level stops the read though the team level is valid' '4 1' \
  "$(exit_and_count "^comment-settings: $ORG: comment_lint is 'loud', not off, report or block" bash "$SUT" --lint "$repo")"
repo="$(org_repo $'comment_edit_scope: diff\n' $'comment_edit_scope: files\n' -)" || exit 2
check 'the org file supplies no remover key' "comment_edit_scope${TAB}files${TAB}$TEAM" "$(lines_for "$repo" comment_edit_scope)"

repo="$(org_repo $'comment_lint_allow:\n  - "^org"\ncomment_lint_exclude:\n  - "org/**"\ncomment_lint_keep_opening:\n  - "o.sh"\n' - $'comment_lint: block\ncomment_lint_allow:\n  - "^team"\ncomment_lint_exclude:\n  - "vendor/**"\n')" || exit 2
check '--lint prints the key lines, then the exclude, keep-opening and allow items, each list line named by its key' \
  "$(bash "$SUT" "$repo")"$'\n'"comment_lint_exclude${TAB}org/**"$'\n'"comment_lint_exclude${TAB}vendor/**"$'\n'"comment_lint_keep_opening${TAB}o.sh"$'\n'"comment_lint_allow${TAB}^org"$'\n'"comment_lint_allow${TAB}^team" \
  "$(bash "$SUT" --lint "$repo")"
check '--lint reads the lint level from the team file' "comment_lint${TAB}block${TAB}$POLICY" "$(bash "$SUT" --lint "$repo" | grep "^comment_lint${TAB}")"
repo="$(org_repo $'comment_lint_allow:\n  - a\ncomment_lint_allow:\n  - b\n' $'comment_lint: report\n' $'comment_lint_allow:\n  - "^team"\n')" || exit 2
check '--lint names an org file that does not parse once, after the moved-key warning' \
  "comment-settings: $TEAM sets comment_lint; move them to $POLICY"$'\n'"comment-settings: none of the settings in $ORG were read: it $DUPLICATE_ALLOW" \
  "$(stderr_for --lint "$repo")"
check '--lint outside a git working tree prints the unset key lines and no list line' \
  "$(bash "$SUT" "$plain")" "$(bash "$SUT" --lint "$plain")"

SHIPPED=melodic-software/standards:components/comment-policy/comment-policy.org.yaml
OPT_IN=docs/conventions/source-control.yaml
for line in 'standards_repository: melodic-software/standards' $'standards_repository: melodic-software/standards\r' \
  'standards_repository: "Melodic-Software/Standards" # the org' "standards_repository: 'melodic-software/standards'" \
  'standards_repository : melodic-software/standards' '"standards_repository": melodic-software/standards' \
  $'\xef\xbb\xbfstandards_repository: melodic-software/standards'; do
  repo="$(repo_with - -)" || exit 2
  printf '%s\nbabysit_loop_tier: worker\n' "$line" >"$repo/$OPT_IN"
  check "$(printf %q "$line") without an org file reads the shipped baseline, named as the source" \
    "comment_posture${TAB}necessary${TAB}$SHIPPED"$'\n'"comment_lint${TAB}block${TAB}$SHIPPED" \
    "$(bash "$SUT" "$repo" | grep -E '^comment_(posture|lint)'"$TAB")"
done
synced="$(repo_with - -)" || exit 2
cp "$HERE/../../comment-policy/comment-policy.org.yaml" "$synced/$ORG"
check 'the shipped baseline supplies the allow list a synced copy would' \
  "$(bash "$SUT" --list comment_lint_allow "$synced")" "$(bash "$SUT" --list comment_lint_allow "$repo")"
printf 'comment_lint: off\ncomment_lint_exclude:\n  - "own/**"\n' >"$repo/$POLICY"
check 'a team value looser than the shipped baseline is named and the baseline stands' \
  "comment-settings: $POLICY sets comment_lint: off, looser than block in $SHIPPED; block stands" "$(stderr_for "$repo")"
cp "$repo/$POLICY" "$synced/$POLICY"
check "the team file's lists join the shipped baseline as they join a synced copy" \
  "$(bash "$SUT" --list comment_lint_exclude "$synced")" "$(bash "$SUT" --list comment_lint_exclude "$repo")"
cp "$synced/$ORG" "$repo/$ORG"
rm "$repo/$POLICY"
check 'an org file equal to the shipped baseline prints no warning' '' "$(stderr_for "$repo")"
sed 's/$/\r/' "$synced/$ORG" >"$repo/$ORG"
check 'an org file that differs from the shipped baseline in line endings only prints no warning' '' "$(stderr_for "$repo")"
printf 'comment_lint: report\ncomment_lint_allow:\n  - "^stray"\n' >"$repo/$ORG"
check "a repository that names standards does not read its own org file's level" \
  "comment_lint${TAB}block${TAB}$SHIPPED" "$(lines_for "$repo" comment_lint)"
check "a repository that names standards does not read its own org file's lists" \
  "$(bash "$SUT" --list comment_lint_allow "$synced")" "$(bash "$SUT" --list comment_lint_allow "$repo")"
unread="comment-settings: $ORG is not read, since $OPT_IN takes the organization policy from melodic-software/standards. Fix: move this repository's own entries to $POLICY and delete $ORG"
check 'an org file that is not read is named with the fix' "$unread" "$(stderr_for "$repo")"
check '--lint names an org file that is not read' "$unread" "$(stderr_for --lint "$repo")"
printf 'comment_posture: none\ncomment_lint_allow:\n  - "^own"\n' >"$repo/$POLICY"
check "the repository's own policy file still tightens the shipped baseline" \
  "comment_posture${TAB}none${TAB}$POLICY" "$(lines_for "$repo" comment_posture)"
check "the repository's own policy file still adds to the shipped lists" \
  "$(bash "$SUT" --list comment_lint_allow "$synced")"$'\n^own' "$(bash "$SUT" --list comment_lint_allow "$repo")"

for line in 'standards_repository: none' ' standards_repository: acme/rules' \
  '# standards_repository: melodic-software/standards' 'other:
  standards_repository: melodic-software/standards'; do
  repo="$(repo_with - -)" || exit 2
  unset_lines="$(bash "$SUT" --lint "$repo" 2>&1)"
  printf '%s\n' "$line" >"$repo/$OPT_IN"
  check "no opt-in, no change: $line" "$unset_lines" "$(bash "$SUT" --lint "$repo" 2>&1)"
done

NAMED=acme/rules:components/comment-policy/comment-policy.org.yaml
named_org() {
  mkdir -p "$1/components/comment-policy"
  printf 'comment_posture: necessary\ncomment_lint: %s\ncomment_lint_allow:\n  - "^std"\n' "$2" \
    >"$1/components/comment-policy/comment-policy.org.yaml"
}
track_org() { git -C "$1" add components/comment-policy; }
clone_of() {
  git init -q "$1"
  git -C "$1" remote add origin "$2"
}
missing_org() { bash "$SUT" "$1" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}$NAMED: not read: $2"; }
repo="$(repo_with - -)"
RULES="$repo/.git/info/lefthook-remotes/rules-main"
printf 'comment_lint_allow:\n  - "^team"\n' >"$repo/$POLICY"
printf '\xef\xbb\xbf"standards_repository" : "acme/rules" # why\r\n' >"$repo/$OPT_IN"
err="$(stderr_for --lint "$repo")"
check 'a named repository without a checkout makes level and posture invalid, with the fix' '2' \
  "$(missing_org "$repo" '.*no checkout of acme/rules.*remotes.*lefthook install.*Not a fix:')"
check 'its missing lists are named once' '1|1' \
  "$(wc -l <<<"$err" | tr -d ' ')|$(grep -c "$NAMED.*entries do not apply" <<<"$err")"
clone_of "$RULES" https://github.com/Acme/Rules.git
out="$(bash "$SUT" "$repo" 2>&1)"
check 'a checkout without the org file is an error with the fix' '3|1' \
  "$?|$(grep -c 'the checkout of acme/rules holds no .*comment-policy.org.yaml.*lefthook install' <<<"$out")"
named_org "$RULES" block
out="$(bash "$SUT" "$repo" 2>&1)"
check 'an org file that git does not track in the checkout is an error, not read' '3|1' \
  "$?|$(grep -c 'git does not track components/comment-policy/comment-policy.org.yaml there. Fix: delete that file' <<<"$out")"
printf 'comment_lint: off\n' >"$repo/$ORG"
out="$(bash "$SUT" "$repo" 2>&1)"
check "nor does the repository's own org file stand in for it" '3|1' \
  "$?|$(grep -c 'git does not track ' <<<"$out")"
rm "$repo/$ORG"
track_org "$RULES"
check 'the lefthook checkout of the named repository supplies level and posture' \
  "comment_posture${TAB}necessary${TAB}$NAMED"$'\n'"comment_lint${TAB}block${TAB}$NAMED" \
  "$(bash "$SUT" "$repo" | grep -E '^comment_(posture|lint)'"$TAB")"
check 'its allow list joins the team list' $'^std\n^team' "$(bash "$SUT" --list comment_lint_allow "$repo")"
printf 'comment_lint: off\n' >"$repo/$ORG"
read_settings "$repo"
check "a named repository's checkout is read instead of the repository's own org file" "comment_lint${TAB}block${TAB}$NAMED" \
  "$(line_of comment_lint)"
check 'and that org file is named with the fix' \
  "comment-settings: $ORG is not read, since $OPT_IN takes the organization policy from acme/rules. Fix: move this repository's own entries to $POLICY and delete $ORG" \
  "$(<"$TMP/err")"
git -C "$RULES" remote set-url origin git@github.com:other/rules
check "without a checkout of the named repository the repository's own org file is read" "comment_lint${TAB}off${TAB}$ORG" \
  "$(lines_for "$repo" comment_lint)"
rm "$repo/$ORG"
out="$(bash "$SUT" "$repo" 2>&1)"
check 'a checkout of another repository with the same name is an error' '3|1' \
  "$?|$(grep -c 'the folder for acme/rules holds another repository.*delete that folder' <<<"$out")"
git -C "$RULES" remote set-url origin git@github.com:acme/rules
git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m base
git -C "$repo" worktree add -q "$repo-wt"
mkdir -p "$repo-wt/docs/conventions"
cp "$repo/$OPT_IN" "$repo-wt/$OPT_IN"
check 'a linked worktree reads the checkout of its clone' "comment_lint${TAB}block${TAB}$NAMED" "$(lines_for "$repo-wt" comment_lint)"
clone_of "$TMP/std-other" https://github.com/melodic-software/standards
named_org "$TMP/std-other" report
track_org "$TMP/std-other"
check 'STANDARDS_DIR, a checkout of melodic-software/standards, does not stand in for another repository' \
  "comment_lint${TAB}block${TAB}$NAMED" "$(STANDARDS_DIR="$TMP/std-other" lines_for "$repo" comment_lint)"
rm -rf "$RULES"
check 'nor does it when that repository has no checkout' '2' "$(STANDARDS_DIR="$TMP/std-other" missing_org "$repo" '.*no checkout')"

ACME_STD="$TMP/acme-corp-standards"
ACME_NAMED=acme-corp/standards:components/comment-policy/comment-policy.org.yaml
clone_of "$ACME_STD" https://github.com/Acme-Corp/Standards.git
named_org "$ACME_STD" block
track_org "$ACME_STD"
acme_repo="$(repo_with - -)" || exit 2
printf 'standards_repository: Acme-Corp/Standards\n' >"$acme_repo/$OPT_IN"
check 'STANDARDS_DIR honors a synthetic acme-corp/standards checkout with matching origin' \
  "comment_posture${TAB}necessary${TAB}$ACME_NAMED"$'\n'"comment_lint${TAB}block${TAB}$ACME_NAMED" \
  "$(STANDARDS_DIR="$ACME_STD" bash "$SUT" "$acme_repo" | grep -E '^comment_(posture|lint)'"$TAB")"
check 'STANDARDS_DIR with a mismatched origin URL is rejected for acme-corp/standards' '2' \
  "$(STANDARDS_DIR="$TMP/std-other" bash "$SUT" "$acme_repo" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}$ACME_NAMED: not read: .*no checkout of acme-corp/standards")"
cp -R "$HERE/.." "$ACME_STD/components/lefthook"
check 'a script run from a synthetic acme-corp/standards checkout reads its own baseline beside it' \
  "comment_lint${TAB}block${TAB}$ACME_NAMED" \
  "$(bash "$ACME_STD/components/lefthook/comment-lint/comment-settings.sh" "$acme_repo" | grep "^comment_lint$TAB")"
git -C "$ACME_STD" rm -q --cached components/comment-policy/comment-policy.org.yaml
named_org "$ACME_STD" off
out="$(bash "$ACME_STD/components/lefthook/comment-lint/comment-settings.sh" "$acme_repo" 2>&1)"
check 'an untracked adjacent baseline in a synthetic acme-corp/standards checkout exits 3 instead of reading off' '3|1' \
  "$?|$(grep -c 'git does not track components/comment-policy/comment-policy.org.yaml there' <<<"$out")"
rm "$ACME_STD/components/comment-policy/comment-policy.org.yaml"
out="$(bash "$ACME_STD/components/lefthook/comment-lint/comment-settings.sh" "$acme_repo" 2>&1)"
check 'a synthetic acme-corp/standards checkout with a missing baseline exits 3 naming acme-corp/standards' '3|1' \
  "$?|$(grep -c 'Fix: check out components/comment-policy of acme-corp/standards again' <<<"$out")"
no_origin_std="$TMP/no-origin-std"
git init -q "$no_origin_std"
mkdir -p "$no_origin_std/components"
cp -R "$HERE/.." "$no_origin_std/components/lefthook"
named_org "$no_origin_std" block
track_org "$no_origin_std"
check 'an origin-less checkout does not claim its adjacent baseline for another standards_repository' '2' \
  "$(bash "$no_origin_std/components/lefthook/comment-lint/comment-settings.sh" "$acme_repo" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}$ACME_NAMED: not read: .*no checkout of acme-corp/standards")"
acme_mixed="$acme_repo/.git/info/lefthook-remotes/Standards-main"
clone_of "$acme_mixed" https://github.com/Acme-Corp/Standards.git
printf 'comment_lint: off\n' >"$acme_repo/$ORG"
out="$(bash "$SUT" "$acme_repo" 2>&1)"
check 'a matching lefthook checkout missing the org file exits 3 even beside a local org file' '3|1' \
  "$?|$(grep -c 'the checkout of acme-corp/standards holds no ' <<<"$out")"
rm "$acme_repo/$ORG"
named_org "$acme_mixed" block
track_org "$acme_mixed"
check 'a mixed-case lefthook-remotes folder matches mixed-case standards_repository' \
  "comment_lint${TAB}block${TAB}$ACME_NAMED" "$(lines_for "$acme_repo" comment_lint)"

named_org "$TMP/std-env" report

plugin="$TMP/plugin/scripts"
mkdir -p "$plugin"
cp "$HERE/comment-settings.sh" "$HERE/resolve-convention-home.sh" "$HERE/../lib/yaml-subset.awk" \
  "$HERE/../lib/standards-checkout.sh" "$plugin"
printf 'standards_repository: Melodic-Software/Standards\n' >"$repo/$OPT_IN"
in_plugin() { bash "$plugin/comment-settings.sh" "$repo" 2>&1; }
refused_dir() {
  local out rc
  out="$(STANDARDS_DIR="$2" in_plugin)"
  rc=$?
  check "$1 is an error with its own fix" '3|1|1' "$rc|$(wc -l <<<"$out" | tr -d ' ')|$(grep -c "$3" <<<"$out")"
}
named_org "$TMP/host/vendor/std" block
clone_of "$TMP/host" https://github.com/acme/host
git -C "$TMP/host" add vendor
for own in '' off; do
  [[ -z "$own" ]] || printf 'comment_lint: %s\n' "$own" >"$repo/$ORG"
  label="${own:+, also beside an own org file that says $own,}"
  refused_dir "a STANDARDS_DIR that is no git checkout$label" "$TMP/std-env" \
    "git cannot read the checkout .*Fix: run git -C $TMP/std-env status"
  refused_dir "a STANDARDS_DIR inside another repository$label" "$TMP/host/vendor/std" \
    'that folder is part of another git repository. Fix: set STANDARDS_DIR to a checkout of melodic-software/standards, or unset it'
done
git init -q "$TMP/std-env"
refused_dir 'an org file that git does not track in STANDARDS_DIR, also beside an own org file that says off,' "$TMP/std-env" \
  'git does not track .*Fix: delete that file'
rm "$repo/$ORG"
track_org "$TMP/std-env"
check 'outside the standards checkout the script reads STANDARDS_DIR' "comment_lint${TAB}report${TAB}$SHIPPED" \
  "$(STANDARDS_DIR="$TMP/std-env" in_plugin | grep "^comment_lint$TAB")"
STD_CLONE="$repo/.git/info/lefthook-remotes/standards-main"
clone_of "$STD_CLONE" https://github.com/melodic-software/standards
named_org "$STD_CLONE" block
track_org "$STD_CLONE"
check 'and the lefthook checkout without it' "comment_lint${TAB}block${TAB}$SHIPPED" "$(in_plugin | grep "^comment_lint$TAB")"
mkdir -p "$TMP/no-org"
out="$(STANDARDS_DIR="$TMP/no-org" in_plugin)"
check 'a STANDARDS_DIR without the org file is an error with its own fix' '3|1|1' \
  "$?|$(wc -l <<<"$out" | tr -d ' ')|$(grep -c 'STANDARDS_DIR holds no .*Fix: set it to a checkout' <<<"$out")"
rm -r "$STD_CLONE/components"
out="$(in_plugin)"
check 'a lefthook checkout of standards without the org file is an error too' '3|1' \
  "$?|$(grep -c 'the checkout of melodic-software/standards holds no .*lefthook install' <<<"$out")"

engine="$TMP/partial/components/lefthook"
mkdir -p "$TMP/partial/components"
clone_of "$TMP/partial" https://github.com/melodic-software/standards
cp -R "$HERE/.." "$engine"
broken="$TMP/partial/components/comment-policy/comment-policy.org.yaml"
repo="$(repo_with $'comment_lint: report\n' -)" || exit 2
printf 'standards_repository: melodic-software/standards\n' >"$repo/$OPT_IN"
read_broken() {
  local label="$1" out rc
  shift
  out="$(bash "$engine/comment-lint/comment-settings.sh" "$@" 2>&1)"
  rc=$?
  check "an opted-in repository exits 3 and names the file: $label" '3|1|1' \
    "$rc|$(wc -l <<<"$out" | tr -d ' ')|$(grep -cF "$broken" <<<"$out")"
}
mkdir -p "${broken%/*}"
for state in missing unparsable empty 'without a posture' 'with an invalid level'; do
  case "$state" in
    unparsable) printf 'comment_lint: block\ncomment_lint: block\n' >"$broken" ;;
    empty) : >"$broken" ;;
    'without a posture') printf 'comment_lint: block\n' >"$broken" ;;
    'with an invalid level') printf 'comment_posture: necessary\ncomment_lint: strict\n' >"$broken" ;;
    *) ;;
  esac
  [[ ! -f "$broken" ]] || track_org "$TMP/partial"
  read_broken "baseline $state, key lines" "$repo"
  read_broken "baseline $state, --lint" --lint "$repo"
  read_broken "baseline $state, --list" --list comment_lint_allow "$repo"
done

bound_repo() {
  local d
  d="$(mktemp -d "$TMP/bound.XXXXXX")" || exit 2
  git -C "$d" init -q
  mkdir -p "$d/config/team"
  printf '<!-- BEGIN GENERATED: convention-home -->\n%s\n<!-- END GENERATED: convention-home -->\n' "$1" >"$d/AGENTS.md"
  printf 'comment_posture: necessary\ncomment_edit_scope: files\n' >"$d/config/team/code-tidying.yaml"
  printf 'comment_edit_scope: diff\n' >"$d/config/team/code-tidying.local.yaml"
  printf '%s\n' "$d"
}

repo="$(bound_repo "Team conventions live in \`config/team\`.")" || exit 2
read_settings "$repo"
check 'a bound home supplies the team layer' \
  "comment_posture${TAB}necessary${TAB}config/team/code-tidying.yaml" "$(line_of comment_posture)"
check 'a bound home supplies the personal override' \
  "comment_edit_scope${TAB}diff${TAB}config/team/code-tidying.local.yaml" "$(line_of comment_edit_scope)"

repo="$(bound_repo "Team conventions live in \`config/missing\`.")" || exit 2
check 'a broken pointer leaves the layers out' \
  "comment_posture${TAB}unset${TAB}the convention-home pointer is broken" "$(lines_for "$repo" comment_posture)"

repo="$(repo_with $'comment_posture: necessary\n' -)" || exit 2
printf '<!-- BEGIN GENERATED: convention-home -->\ndeclined\n<!-- END GENERATED: convention-home -->\n' >"$repo/AGENTS.md"
check 'a declined home reads docs/conventions' \
  "comment_posture${TAB}necessary${TAB}$TEAM" "$(lines_for "$repo" comment_posture)"

check 'outside a git working tree the layers do not apply' \
  "comment_posture${TAB}unset${TAB}not in a git working tree" "$(lines_for "$plain" comment_posture)"

repo="$(policy_repo - - $'comment_posture: explanatory\ncomment_lint: report\nclass_c_max_lines: 9\ndoc_scope: all\ndoc_max_lines: 10\ncomment_lint_allow:\n  - "^yaml-only"\n' $'comment_posture: none\n')" || exit 2
cat >"$repo/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "standardsRepository": "melodic-software/standards",
    "commentPolicy": {
      "posture": "necessary",
      "lint": "block",
      "classCMaxLines": 4,
      "docScope": "public",
      "docMaxLines": 3,
      "keepList": "default",
      "allow": ["^auto-allow$"],
      "exclude": ["gen/**"],
      "keepOpening": ["scripts/banner.sh"]
    }
  }
}
JSON
read_settings "$repo"
check 'automation.json commentPolicy.lint wins over comment-policy.yaml' \
  "comment_lint${TAB}block${TAB}automation.json" "$(line_of comment_lint)"
check 'automation.json commentPolicy.classCMaxLines wins over comment-policy.yaml' \
  "class_c_max_lines${TAB}4${TAB}automation.json" "$(line_of class_c_max_lines)"
check 'automation.json commentPolicy.docMaxLines tightens org baseline and wins' \
  "doc_max_lines${TAB}3${TAB}automation.json" "$(line_of doc_max_lines)"
check 'personal comment-policy.local.yaml still overrides automation.json posture' \
  "comment_posture${TAB}none${TAB}$POLICY_PERSONAL" "$(line_of comment_posture)"
check 'automation.json commentPolicy.exclude supplies exclude list' \
  'gen/**' "$(bash "$SUT" --list comment_lint_exclude "$repo")"
check 'automation.json commentPolicy.keepOpening supplies keepOpening list' \
  'scripts/banner.sh' "$(bash "$SUT" --list comment_lint_keep_opening "$repo")"
check 'automation.json standardsRepository opts into org baseline plus automation.json allow list' \
  '1' "$(bash "$SUT" --list comment_lint_allow "$repo" | grep -c '^\^auto-allow\$')"

cat >"$repo/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "standardsRepository": "melodic-software/standards",
    "commentPolicy": {
      "lint": "off"
    }
  }
}
JSON
check 'automation.json cannot loosen org baseline comment_lint' \
  "comment_lint${TAB}block${TAB}$SHIPPED" \
  "$(lines_for "$repo" comment_lint)"

printf '{"schemaVersion":1}\n' >"$repo/automation.json"
check 'automation.json without conventions falls back to comment-policy.yaml' \
  "comment_lint${TAB}report${TAB}$POLICY" "$(lines_for "$repo" comment_lint)"
check 'automation.json without conventions falls back to comment-policy.yaml allow list' \
  '^yaml-only' "$(bash "$SUT" --list comment_lint_allow "$repo")"

no_reader="$TMP/no-reader"
mkdir "$no_reader"
for tool in awk bash cmp dirname git grep tr; do
  ln -s "$(command -v "$tool")" "$no_reader/$tool"
done
without_reader() { PATH="$no_reader" bash "$SUT" "$@" 2>&1; }
count_in() { grep -cF -- "$2" <<<"$1"; }

repo="$(policy_repo - - $'comment_lint: report\n' -)" || exit 2
printf '{"schemaVersion":1,"conventions":{"commentPolicy":{"lint":"block","allow":["^a$"]}}}\n' >"$repo/automation.json"
out="$(without_reader "$repo" | grep "^comment_lint${TAB}invalid${TAB}automation.json: ")"
check 'without jq and node the invalid line says what to install, not that the file is broken' '1 0' \
  "$(count_in "$out" 'install a working jq') $(count_in "$out" 'does not parse')"
out="$(without_reader --list comment_lint_allow "$repo")"
check 'without jq and node an unread list says what to install' '1 0' \
  "$(count_in "$out" 'install a working jq') $(count_in "$out" 'does not parse')"

printf '{"schemaVersion":1,"conventions":{"standardsRepository":"acme/rules","commentPolicy":{"lint":"block"}}}\n' >"$repo/automation.json"
out="$(PATH="$no_reader" bash "$SUT" --lint "$repo" 2>&1 >/dev/null)"
check 'without jq and node --lint states the fix once and what each list loses' '1 1 1 1 1' \
  "$(count_in "$out" 'install a working jq') $(count_in "$out" 'comment_lint_exclude read as empty') $(count_in "$out" 'comment_lint_keep_opening read as empty') $(count_in "$out" 'comment_lint_allow read as empty') $(count_in "$out" 'entries do not apply')"
check 'without jq and node one unread file gives one invalid line for a key' '1' \
  "$(count_in "$(without_reader "$repo")" "comment_lint${TAB}invalid${TAB}")"

printf '{"schemaVersion":1,"conventions":{"standardsRepository":"melodic-software/standards"}}\n' >"$repo/automation.json"
rm "$repo/$POLICY"
out="$(without_reader "$repo" | grep "^comment_lint${TAB}invalid${TAB}automation.json: ")"
check 'without jq and node an unread standardsRepository names automation.json and what to install' '1' "$(count_in "$out" 'install a working jq')"
printf 'standards_repository: melodic-software/standards\n' >"$repo/$OPT_IN"
out="$(without_reader "$repo")"
check 'without jq and node source-control.yaml still names the organization policy' '1' \
  "$(count_in "$out" "comment_lint${TAB}block${TAB}melodic-software/standards:")"

refusal() {
  local out rc=0
  out="$(bash "$SUT" "$@" "$repo" 2>&1)" || rc=$?
  printf '%s %s %s %s %s' "$rc" "$(count_in "$out" "comment-settings: automation.json: ")" \
    "$(count_in "$out" 'Fix: ')" "$(count_in "$out" 'Not a fix: ')" "$(count_in "$out" "$TAB")"
}
for repo in "$repo" "$(policy_repo - - - -)"; do
  for text in '{broken' $'{broken\n"commentPolicy"' '{"conventions":{"standardsRepository":"melodic-software/standards"}' '' '[]' '{}{}'; do
    printf '%s' "$text" >"$repo/automation.json"
    check "automation.json as '$text' stops the read" '4 1 1 1 0' "$(refusal)"
    check "automation.json as '$text' stops the lint read" '4 1 1 1 0' "$(refusal --lint)"
  done
  for value in '"melodic-software"' '"https://github.com/melodic-software/standards"' '"melodic-software/standards\n"' '" "' '""' 5 '{}' '["melodic-software/standards"]'; do
    printf '{"conventions":{"standardsRepository":%s}}' "$value" >"$repo/automation.json"
    check "standardsRepository $value stops the read" '4 1 1 1 0' "$(refusal)"
  done
  for value in '"melodic-software/standards"' '[{"standardsRepository":"melodic-software/standards"}]' false; do
    printf '{"conventions":%s}' "$value" >"$repo/automation.json"
    check "conventions $value stops the read" '4 1 1 1 0' "$(refusal)"
  done
  for value in '"off"' '["block"]' '{"lint":""}' '{"lint":"block\n"}' '{"lint":"loud"}' '{"lint":true}' '{"posture":"none\n"}' '{"keepList":"x\ncomment_lint\toff\tautomation.json"}' '{"docMaxLines":[3]}' '{"exclude":"**"}' '{"allow":["a\nb"]}'; do
    printf '{"conventions":{"commentPolicy":%s}}' "$value" >"$repo/automation.json"
    check "commentPolicy $value stops the read" '4 1 1 1 0' "$(refusal)"
    check "commentPolicy $value stops the lint read" '4 1 1 1 0' "$(refusal --lint)"
  done
  rm "$repo/automation.json"
  ln -s elsewhere.json "$repo/automation.json"
  check 'a symlinked automation.json stops the read' '4 1 1 1 0' "$(refusal)"
  rm "$repo/automation.json"
done
printf '{"conventions":{"commentPolicy":"off"}}' >"$repo/automation.json"
check 'a commentPolicy that is not an object is named' '1' \
  "$(bash "$SUT" "$repo" 2>&1 | grep -c '^comment-settings: automation.json: conventions.commentPolicy is not a JSON object')"
older="$TMP/older"
mkdir -p "$older/comment-lint"
cp "$HERE/comment-settings.sh" "$HERE/resolve-convention-home.sh" "$older/comment-lint/"
cp -R "$HERE/../lib" "$older/lib"
printf 'automation_conventions_get() { return 1; }\n' >"$older/lib/automation-conventions.sh"
printf '{"conventions":{"standardsRepository":"melodic-software/standards"}}' >"$repo/automation.json"
out="$(bash "$older/comment-lint/comment-settings.sh" --lint "$repo" 2>&1)"
check 'an automation-conventions.sh without the needed function stops the read' '4 1' \
  "$? $(count_in "$out" 'Fix: copy comment-settings.sh and every automation-conventions file from one commit')"
for value in '"none"' '"False"' null; do
  printf '{"conventions":{"standardsRepository":%s}}' "$value" >"$repo/automation.json"
  check "standardsRepository $value names no organization policy" \
    "comment_lint${TAB}unset${TAB}no valid value in $TEAM_ONLY" "$(lines_for "$repo" comment_lint)"
done
printf 'standards_repository: melodic-software/standards\n' >"$repo/$OPT_IN"
for value in '"none"|unset' '"False"|unset' 'false|unset' 'null|block'; do
  printf '{"conventions":{"standardsRepository":%s}}' "${value%|*}" >"$repo/automation.json"
  check "standardsRepository ${value%|*} over a standards_repository that names one gives ${value#*|}" \
    "${value#*|}" "$(lines_for "$repo" comment_lint | cut -f 2)"
done
rm "$repo/$OPT_IN"

repair="$TMP/repair.json"
repaired_lint() { COMMENT_SETTINGS_REPAIR="$repair" bash "$SUT" "$repo" 2>/dev/null | grep "^comment_lint$TAB"; }
printf '{"conventions":{"standardsRepository":"none","commentPolicy":{"lint":"report"}}}' >"$repair"
for broken in '{"conventions":{"standardsRepository":"acme","commentPolicy":{"lint":"block"}}}|block' \
  '{"conventions":{"commentPolicy":{"lint":""}}}|report' '{broken|report' '{"conventions":{"commentPolicy":{}}}|unset'; do
  printf '%s' "${broken%|*}" >"$repo/automation.json"
  check "a repair of '${broken%|*}' supplies only what that file does not say" "${broken##*|}" "$(repaired_lint | cut -f 2)"
done

printf 'comment_lint: off\n' >"$repo/$POLICY"
for broken in '{"commentPolicy":{"lint":""}}|{}' '{"commentPolicy":{"lint":"loud"}}|{}' \
  '{"commentPolicy":{"lint":""}}|{"commentPolicy":{"lint":null}}' '{"commentPolicy":"block"}|{}' \
  '{"commentPolicy":{"lint":"block"}|{}' '{"standardsRepository":"acme"}|{}' \
  '{"standardsRepository":"acme/rules"|{"commentPolicy":{"lint":"off"}}' \
  '{"commentPolicy":{"lint":"block",}}|{"commentPolicy":{}}' \
  '{"commentPolicy":{"lint":"block"}|{"commentPolicy":{"posture":"none"}}' \
  '{"commentPolicy":["lint","block"]}|{"commentPolicy":{}}'; do
  printf '{"conventions":%s}' "${broken%%|*}" >"$repo/automation.json"
  printf '{"conventions":%s}' "${broken#*|}" >"$repair"
  check "a repair of ${broken%%|*} as ${broken#*|} leaves the refused setting out, so nothing is read" '4 1 1 1 0' \
    "$(COMMENT_SETTINGS_REPAIR="$repair" refusal)"
done
printf '{"conventions":{"commentPolicy":"block"}}' >"$repo/automation.json"
printf '{"conventions":{"commentPolicy":{"lint":"block"}}}' >"$repair"
check 'a repair may leave out a setting that no copy names' 'block' "$(repaired_lint | cut -f 2)"
printf '{"checks":{"lint":true},"conventions":{"commentPolicy":{"posture":"none",}}}' >"$repo/automation.json"
printf '{"checks":{"lint":true},"conventions":{"commentPolicy":{"posture":"none"}}}' >"$repair"
check 'a repair may leave out a policy setting whose name only another section holds' 'off' "$(repaired_lint | cut -f 2)"
rm "$repo/automation.json"
ln -s elsewhere.json "$repo/automation.json"
printf '{}' >"$repair"
check 'an empty repair of a symlinked automation.json repairs nothing' '4 1 1 1 0' \
  "$(COMMENT_SETTINGS_REPAIR="$repair" refusal)"
printf '{"conventions":{"standardsRepository":"none","commentPolicy":{"lint":"block"}}}' >"$repair"
check 'a repair of a symlinked automation.json sets the level' 'block' "$(repaired_lint | cut -f 2)"

repo="$(policy_repo - - - -)" || exit 2
printf '{"schemaVersion":1,"conventions":{"home":42,"commentPolicy":{"lint":"block"}}}\n' >"$repo/automation.json"
err="$("$BASH" "$SUT" "$repo" 2>&1 >/dev/null)"
status=$?
check 'invalid automation.json conventions.home refuses instead of unsetting a block policy' '4' "$status"
check 'invalid automation.json conventions.home names automation.json on stderr' '1' "$([[ "$err" == *automation.json* ]] && echo 1 || echo 0)"

remoteless="$(mktemp -d "$TMP/remoteless-standards.XXXXXX")"
git -c init.defaultBranch=standards init -q "$remoteless"
mkdir -p "$remoteless/components/comment-policy" "$remoteless/docs/conventions"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$remoteless/components/comment-policy/comment-policy.org.yaml"
printf '"standards_repository" : "acme-corp/standards" # shared policy\n' >"$remoteless/docs/conventions/source-control.yaml"
git -C "$remoteless" add -A
git -C "$remoteless" -c user.name=t -c user.email=t@example.invalid commit -q -m init

repo_match="$(policy_repo - - - -)" || exit 2
printf '{"schemaVersion":1,"conventions":{"standardsRepository":"acme-corp/standards"}}\n' >"$repo_match/automation.json"
check 'remote-less STANDARDS_DIR matches caller naming its YAML standards_repository with inline comment' 'block' \
  "$(STANDARDS_DIR="$remoteless" "$BASH" "$SUT" "$repo_match" | awk -F'\t' '$1 == "comment_lint" { print $2 }')"

repo_other="$(policy_repo - - - -)" || exit 2
printf '{"schemaVersion":1,"conventions":{"standardsRepository":"someone-else/standards"}}\n' >"$repo_other/automation.json"
check 'remote-less STANDARDS_DIR is rejected when caller names a different standards_repository' '2' \
  "$(STANDARDS_DIR="$remoteless" "$BASH" "$SUT" "$repo_other" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}someone-else/standards:components/comment-policy/comment-policy.org.yaml: not read: .*no checkout of someone-else/standards")"

remoteless_auto="$(mktemp -d "$TMP/remoteless-auto-standards.XXXXXX")"
git -c init.defaultBranch=standards init -q "$remoteless_auto"
mkdir -p "$remoteless_auto/components/comment-policy"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$remoteless_auto/components/comment-policy/comment-policy.org.yaml"
printf '{"schemaVersion":1,"conventions":{"standardsRepository":"acme-corp/standards"}}\n' >"$remoteless_auto/automation.json"
git -C "$remoteless_auto" add -A
git -C "$remoteless_auto" -c user.name=t -c user.email=t@example.invalid commit -q -m init

check 'remote-less STANDARDS_DIR with only automation.json matches its declared standardsRepository' 'block' \
  "$(STANDARDS_DIR="$remoteless_auto" "$BASH" "$SUT" "$repo_match" | awk -F'\t' '$1 == "comment_lint" { print $2 }')"
check 'remote-less STANDARDS_DIR with only automation.json rejects a different standardsRepository' '2' \
  "$(STANDARDS_DIR="$remoteless_auto" "$BASH" "$SUT" "$repo_other" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}someone-else/standards:components/comment-policy/comment-policy.org.yaml: not read: .*no checkout of someone-else/standards")"
no_jq_bin="$(mktemp -d "$TMP/no-jq-bin.XXXXXX")"
for tool in awk basename cat cmp cut dirname env git grep head mktemp sed sh tr node; do
  tool_path="$(command -v "$tool" || true)"
  [[ -n "$tool_path" ]] && ln -s "$tool_path" "$no_jq_bin/$tool"
done
check 'remote-less STANDARDS_DIR with only automation.json rejects mismatch using node without jq' '2' \
  "$(PATH="$no_jq_bin" STANDARDS_DIR="$remoteless_auto" "$BASH" "$SUT" "$repo_other" | grep -cE "^comment_(lint|posture)${TAB}invalid${TAB}someone-else/standards:components/comment-policy/comment-policy.org.yaml: not read: .*no checkout of someone-else/standards")"
printf '{"schemaVersion":1,"conventions":{"standardsRepository":false}}\n' >"$remoteless/automation.json"
check 'remote-less STANDARDS_DIR with automation.json false overrides YAML declaration' 'block' \
  "$(STANDARDS_DIR="$remoteless" "$BASH" "$SUT" "$repo_other" | awk -F'\t' '$1 == "comment_lint" { print $2 }')"

repo="$(org_repo $'comment_posture: necessary\ncomment_lint: block\ndoc_scope: public\ndoc_max_lines: 5\n' - -)" || exit 2
printf '{"schemaVersion":1,"conventions":{"commentPolicy":{"lint":"report","docMaxLines":12}}}\n' >"$repo/automation.json"
read_settings "$repo"
check 'automation.json may opt comment_lint down to report' "comment_lint${TAB}report${TAB}automation.json" "$(line_of comment_lint)"
check 'automation.json may raise doc_max_lines above the org default' "doc_max_lines${TAB}12${TAB}automation.json" "$(line_of doc_max_lines)"
printf '{"schemaVersion":1,"conventions":{"commentPolicy":{"lint":"off","posture":"explanatory","docScope":"all"}}}\n' >"$repo/automation.json"
read_settings "$repo"
check 'automation.json still cannot loosen comment_lint to off' "comment_lint${TAB}block${TAB}$ORG" "$(line_of comment_lint)"
check 'automation.json still cannot loosen comment_posture or doc_scope' "necessary|public" "$(line_of comment_posture | cut -f2)|$(line_of doc_scope | cut -f2)"

if ((fails > 0)); then
  printf '%d check(s) failed\n' "$fails" >&2
  exit 1
fi
echo "all checks passed"
