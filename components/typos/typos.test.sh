#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

cd "$root" || exit 1
config='_typos.toml'

if ! command -v typos >/dev/null 2>&1; then
  skip_suite 'typos not installed'
fi

typos --config "$config" components/typos/fixtures/good >/dev/null 2>&1
rc=$?
assert_exit 'good fixture exits 0' 0 "$rc"

out="$(typos --config "$config" components/typos/fixtures/bad 2>&1)"
rc=$?
assert_exit 'bad fixture exits 2' 2 "$rc"
assert_contains 'bad fixture reports a correction' "$out" 'should be'

typos --config "$config" components/typos/fixtures/good/Scansion.txt >/dev/null 2>&1
rc=$?
assert_exit 'DUM scansion fixture exits 0' 0 "$rc"

lower_fixture='components/typos/fixtures/bad/ScansionLower.txt'
lower_token="$(grep -v '^#' "$lower_fixture" | tr -d '[:space:]')"
lower_out="$(typos --config "$config" "$lower_fixture" 2>&1)"
rc=$?
assert_exit 'scansion lower fixture exits 2' 2 "$rc"
assert_contains 'scansion lower still corrected' "$lower_out" 'should be'
assert_contains 'scansion lower names the fixture token' "$lower_out" "$lower_token"

work="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$work"' EXIT
parent_config="$work/parent.toml"
sed '/^DUM = "DUM"$/d' "$config" >"$parent_config"
typos --isolated --config "$parent_config" components/typos/fixtures/good/Scansion.txt >/dev/null 2>&1
rc=$?
assert_exit 'parent config rejects uppercase DUM' 2 "$rc"

british_fixture='components/typos/fixtures/bad/BritishVariants.txt'
british_out="$(typos --config "$config" "$british_fixture" 2>&1)"
rc=$?
assert_exit 'british variants fixture exits 2' 2 "$rc"
for british_token in $(grep -v '^#' "$british_fixture" | tr -d '\r'); do
  assert_contains "british variant $british_token still corrected" \
    "$british_out" "\`$british_token\` should be"
done

clone="$work/clone"
mkdir -p "$clone/.github" "$clone/.git" "$clone/linked-worktree"
cp components/typos/fixtures/bad/Violations.txt "$clone/.github/planted.txt"
cp components/typos/fixtures/bad/Violations.txt "$clone/.git/COMMIT_EDITMSG"
cp components/typos/fixtures/bad/Violations.txt "$clone/linked-worktree/.git"
scanned="$(typos --isolated --config "$config" --files "$clone")"
assert_eq 'the scan reads hidden folders and no git data' "$clone/.github/planted.txt" "$scanned"
typos --isolated --config "$config" "$clone" >/dev/null 2>&1
rc=$?
assert_exit 'a misspelling in a hidden folder exits 2' 2 "$rc"

third_party="$work/third-party"
for folder in vendor/github tools/vendor packages/prompts/upstream src prompts upstream; do
  mkdir -p "$third_party/$folder"
  cp components/typos/fixtures/bad/Violations.txt "$third_party/$folder/planted.txt"
done
third_party_out="$(cd "$third_party" && typos --isolated --config "$root/$config" --format brief . 2>&1)"
rc=$?
assert_exit 'a misspelling beside third-party folders exits 2' 2 "$rc"
assert_eq 'typos leaves out third-party folders and reads all others' \
  $'./prompts/planted.txt\n./src/planted.txt\n./upstream/planted.txt' "$(cut -d: -f1 <<<"$third_party_out" | sort -u)"
named_out="$(cd "$third_party" && typos --isolated --force-exclude --config "$root/$config" --format brief vendor/github/planted.txt src/planted.txt 2>&1)"
assert_eq 'a hook that names the files leaves out the same ones' 'src/planted.txt' "$(cut -d: -f1 <<<"$named_out" | sort -u)"

printf '/[Uu]ser[Ss]ettings/\n' >"$work/unity.gitignore"
typos --isolated --config "$config" "$work/unity.gitignore" >/dev/null 2>&1
rc=$?
assert_exit 'a word with case classes in an ignore pattern exits 0' 0 "$rc"

check_stated_fix() {
  local job=standards-typos text table entry identifier misspelled="te""h" corrected="gr""ey"
  text="$(stated_text standards-typos)"
  new_hook_consumer "$work"

  assert_contains "$job says to correct the spelling" "$text" 'Correct the spelling at each place above (a file name counts too), or install the missing tool.'
  printf '%s cat\n' "$misspelled" >"$consumer/notes.txt"
  expect_job_fails 'a misspelled word' 'notes.txt:1:1' "$job" notes.txt
  printf 'the cat\n' >"$consumer/notes.txt"
  expect_stated_fix_passes 'the right spelling' "$job" notes.txt
  mv "$consumer/notes.txt" "$consumer/$misspelled.txt"
  expect_job_fails 'a misspelled file name' "$misspelled.txt" "$job" "$misspelled.txt"
  mv "$consumer/$misspelled.txt" "$consumer/the.txt"
  expect_stated_fix_passes 'the right file name' "$job" the.txt

  table="$(sed -n 's/.* under \(\[[^]]*\]\) as .*/\1/p' <<<"$text")"
  entry="$(sed -n "s/.*\] as \(identifier = 'identifier'\)\..*/\1/p" <<<"$text")"
  printf '%s %sBox %s_box %s-box %s\n' "$misspelled" "$misspelled" "$misspelled" "$misspelled" "$corrected" >"$consumer/names.txt"
  expect_job_fails 'the names of a repository' 'names.txt:1:1' "$job" names.txt
  printf '%s\n' "$table" >"$consumer/_typos.toml"
  for identifier in "$misspelled" "${misspelled}Box" "${misspelled}_box" "$corrected"; do
    printf '%s\n' "${entry//identifier/$identifier}" >>"$consumer/_typos.toml"
  done
  expect_stated_fix_passes "each identifier under $table" "$job" names.txt
}
check_stated_fix

[[ $FAILED -eq 0 ]] || exit 1
