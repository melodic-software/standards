#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

cd "$root" || exit 1

ruff_cfg='ruff.toml'
good='components/ruff/fixtures/good/example.py'
bad_src='components/ruff/fixtures/bad/violations.py.txt'

command -v ruff >/dev/null 2>&1 || skip_suite 'ruff not installed'

tmp="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp"' EXIT
cp "$bad_src" "$tmp/violations.py"
bad="$tmp/violations.py"

ruff check --config "$ruff_cfg" "$good" >/dev/null 2>&1
assert_exit 'good fixture lints clean' 0 "$?"

ruff format --check --config "$ruff_cfg" "$good" >/dev/null 2>&1
assert_exit 'good fixture is already formatted' 0 "$?"

out="$(ruff check --config "$ruff_cfg" --output-format json "$bad" 2>&1)"
assert_exit 'bad fixture exits 1' 1 "$?"
assert_contains 'bad fixture reports banned-api (TID251)' "$out" 'TID251'
assert_contains 'bad fixture reports naive datetime (DTZ005)' "$out" 'DTZ005'
for code in ANN001 ANN002 ANN003 ANN201; do
  assert_contains "bad fixture reports a missing type ($code)" "$out" "\"$code\""
done

complexity_cfg='components/ruff/ruff-complexity.toml'
ruff check --config "$complexity_cfg" "$good" >/dev/null 2>&1
assert_exit 'good fixture passes ruff-complexity preset' 0 "$?"
out="$(ruff check --config "$complexity_cfg" --output-format json "$bad" 2>&1)"
assert_exit 'bad fixture inherits base rules through ruff-complexity preset' 1 "$?"
assert_contains 'ruff-complexity preset still reports banned-api (TID251)' "$out" 'TID251'
cat >"$tmp/many_args.py" <<'EOF'
def compute(a: int, b: int, c: int, d: int, e: int, f: int) -> int:
    return a + b + c + d + e + f
EOF
out="$(ruff check --config "$complexity_cfg" --output-format json "$tmp/many_args.py" 2>&1)"
assert_exit 'six-argument function fails ruff-complexity preset' 1 "$?"
assert_contains 'ruff-complexity preset reports too-many-arguments (PLR0913)' "$out" 'PLR0913'

write_function_with_complexity() {
  local complexity="$1" file="$2" branch
  printf 'def grade(value: str, targets: list[str]) -> int:\n    total = 0\n' >"$file"
  for ((branch = 0; branch < complexity - 1; branch++)); do
    printf '    if value == targets[%s]:\n        total += 1\n' "$branch" >>"$file"
  done
  printf '    return total\n' >>"$file"
}

write_function_with_branches() {
  local pairs="$1" file="$2" pair
  printf 'def grade(value: int) -> int:\n' >"$file"
  for ((pair = 1; pair <= pairs; pair++)); do
    printf '    if value == %s:\n        value += 1\n    else:\n        value += 2\n' "$pair" >>"$file"
  done
  printf '    return value\n' >>"$file"
}

write_function_with_nesting() {
  local depth="$1" file="$2" level indent='    '
  printf 'def grade(rows: list[int]) -> int:\n    total = 0\n' >"$file"
  for ((level = 1; level <= depth; level++)); do
    printf '%sfor item%s in rows:\n' "$indent" "$level" >>"$file"
    indent+='    '
    printf '%stotal += item%s\n' "$indent" "$level" >>"$file"
  done
  printf '    return total\n' >>"$file"
}

remote="$tmp/info/lefthook-remotes/standards"
mkdir -p "$remote/.lefthook/pre-commit" "$remote/components/lefthook" "$tmp/unconfigured/tests" "$tmp/unconfigured/package/tests"
cp "$ruff_cfg" "$remote/ruff.toml"
cp .lefthook/pre-commit/standards-lint-python.sh "$remote/.lefthook/pre-commit/"
cp -R components/lefthook/lib "$remote/components/lefthook/"
hook="$remote/.lefthook/pre-commit/standards-lint-python.sh"

write_function_with_complexity 11 "$tmp/below_limit.py"
write_function_with_complexity 13 "$tmp/above_limit.py"
write_function_with_branches 7 "$tmp/branches_14.py"
write_function_with_branches 8 "$tmp/branches_16.py"
write_function_with_nesting 6 "$tmp/nesting_6.py"
write_function_with_nesting 7 "$tmp/nesting_7.py"
printf 'LIMIT = 4  # TODO(#12): read the limit from the service\n' >"$tmp/tracked_todo.py"
for marker in FIXME HACK XXX; do
  printf 'LIMIT = 4  # %s: read the limit from the service\n' "$marker" >"$tmp/marker_$marker.py"
done
printf 'LIMIT = 4  # TODO: read the limit, see https://example.com\n' >"$tmp/untracked_link.py"
printf 'LIMIT = 4  # type: ignore[misc]  # TODO read the limit\n' >"$tmp/untracked_directive.py"
printf 'LIMIT = 4  # TODO(sam): read the limit from the service\n' >"$tmp/untracked_name.py"
cp "$tmp"/{many_args,below_limit,above_limit,tracked_todo}.py "$tmp"/{branches,nesting,marker,untracked}_*.py "$tmp/unconfigured/"
call="$tmp/unconfigured/call.py"
printf 'import subprocess\n\n\ndef call(argv: list[str]) -> None:\n    subprocess.run(argv, check=True)\n' >"$call"
for copy in tests/call.py package/tests/call.py package/test_call.py test_call.py call_test.py; do
  cp "$call" "$tmp/unconfigured/$copy"
done
sed 's/check=True)$/&  # noqa: S603/' "$call" >"$tmp/unconfigured/tests/marked.py"

cp -R "$tmp/unconfigured" "$tmp/synced"
cp "$ruff_cfg" "$tmp/synced/ruff.toml"
cp -R "$tmp/unconfigured" "$tmp/extending"
cp "$ruff_cfg" "$tmp/extending/.ruff-standards.toml"
printf 'extend = ".ruff-standards.toml"\ntarget-version = "py313"\n' >"$tmp/extending/ruff.toml"

for consumer in unconfigured synced extending; do
  cd "$tmp/$consumer" || exit 1
  RUFF_OUTPUT_FORMAT=json sh "$hook" below_limit.py >/dev/null 2>&1
  assert_exit "$consumer hook accepts complexity 11" 0 "$?"
  out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" above_limit.py 2>/dev/null)"
  assert_exit "$consumer hook rejects complexity 13" 1 "$?"
  assert_contains "$consumer hook reports complexity (C901)" "$out" '"C901"'
  out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" many_args.py 2>/dev/null)"
  assert_contains "$consumer hook reports too many arguments (PLR0913)" "$out" '"PLR0913"'
  assert_contains "$consumer hook says what is not a fix" \
    "$(sh "$hook" above_limit.py 2>&1)" 'For C901, PLR0912, PLR0913 and PLR1702, raising a limit'

  sh "$hook" branches_14.py nesting_6.py tracked_todo.py >/dev/null 2>&1
  assert_exit "$consumer hook accepts 14 branches, 6 nested blocks and a TODO that names its issue" 0 "$?"
  out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" branches_16.py nesting_7.py marker_*.py 2>/dev/null)"
  for code in PLR0912 PLR1702 FIX001 FIX003 FIX004; do
    assert_contains "$consumer hook reports $code" "$out" "\"$code\""
  done
  for untracked in link:TD002 directive:TD002 name:TD003; do
    out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" "untracked_${untracked%:*}.py" 2>&1)"
    assert_contains "$consumer hook reports a TODO without an issue (${untracked%:*})" "$out" "\"${untracked#*:}\""
    assert_contains "$consumer hook names the fix for a TODO without an issue (${untracked%:*})" "$out" 'such as TODO(#12)'
  done

  out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" call.py 2>/dev/null)"
  assert_contains "$consumer hook reports S603 outside tests" "$out" '"S603"'
  stated_fix="$(sh "$hook" call.py 2>&1 | sed -n 's/.*add "\(# noqa: S603 .*\)"\.$/\1/p')"
  assert_contains "$consumer hook states a reasoned noqa for a safe S603 call" \
    "$stated_fix" '# false-positive:'
  sed "s/check=True)\$/&  $stated_fix/" call.py >reasoned.py
  sh "$hook" reasoned.py >/dev/null 2>&1
  assert_exit "$consumer hook accepts the S603 fix that it states" 0 "$?"
  sh "$hook" tests/call.py package/tests/call.py package/test_call.py test_call.py call_test.py >/dev/null 2>&1
  assert_exit "$consumer hook allows S603 in test files" 0 "$?"
  out="$(RUFF_OUTPUT_FORMAT=json sh "$hook" tests/marked.py 2>/dev/null)"
  assert_contains "$consumer hook reports an unneeded S603 noqa (RUF100)" "$out" '"RUF100"'
done
cd "$root" || exit 1

ruff check --config "$complexity_cfg" "$tmp/below_limit.py" >/dev/null 2>&1
assert_exit 'ruff-complexity preset accepts complexity 11' 0 "$?"
out="$(ruff check --config "$complexity_cfg" --output-format json "$tmp/above_limit.py" 2>&1)"
assert_contains 'ruff-complexity preset reports complexity 13 (C901)' "$out" '"C901"'

opted_in="$tmp/opted_in"
mkdir -p "$opted_in/tests"
cp "$ruff_cfg" "$opted_in/.ruff-standards.toml"
printf 'extend = ".ruff-standards.toml"\n\n[lint]\nextend-select = ["PLR0916", "PLR2004", "PT"]\n' >"$opted_in/ruff.toml"
cat >"$opted_in/bool_magic.py" <<'EOF'
def check_policy(a: bool, b: bool, c: bool, d: bool, limit: int) -> bool:
    if a and b and c and d:
        return limit > 42
    return False
EOF
ruff check --config "$complexity_cfg" "$opted_in/bool_magic.py" >/dev/null 2>&1
assert_exit 'ruff-complexity preset stays scoped to C901/PLR0913 (does not trip consumer ceilings)' 0 "$?"
out="$(ruff check --output-format json "$opted_in/bool_magic.py" 2>&1)"
assert_exit 'bool_magic.py fails the opt-in rules' 1 "$?"
assert_contains 'the opt-in rules report too-many-boolean-expressions (PLR0916)' "$out" '"PLR0916"'
assert_contains 'the opt-in rules report magic-value-comparison (PLR2004)' "$out" '"PLR2004"'
printf 'def is_draft(state: str) -> bool:\n    return state == "draft"\n' >"$opted_in/magic_string.py"
out="$(ruff check --output-format json "$opted_in/magic_string.py" 2>&1)"
assert_contains 'the opt-in rules report a magic string (allow-magic-value-types)' "$out" '"PLR2004"'

printf 'def test_threshold(value: int) -> None:\n    assert value == 42\n' >"$opted_in/tests/test_magic.py"
printf 'THRESHOLD = 42\n\n\ndef is_over(value: int) -> bool:\n    return value > 42\n' >"$opted_in/constants.py"
ruff check "$opted_in/tests/test_magic.py" "$opted_in/constants.py" >/dev/null 2>&1
assert_exit 'ruff.toml exempts tests and constants.py from PLR2004' 0 "$?"

check_stated_lint_fix() {
  local job=standards-lint-python command rule code directive
  assert_contains "$job points to the lines that it prints" "$(stated_text standards-lint-python)" \
    'the standards-lint-python lines above give the command and the exceptions'
  printf 'import os\n\nprint("ready")\n' >"$consumer/app.py"
  expect_job_fails 'an unused import' 'app.py:1:8' "$job" app.py

  command="$(sed -n 's/^Ruff can repair each finding marked \[\*\]: //p' <<<"$out")"
  rule="$(grep -oE 'unused-import|F401' <<<"$out" | head -n 1)"
  code="$(ruff rule "$rule" | sed -n '1s/.*(\(.*\))$/\1/p')"
  directive="$(sed -n 's/.*Only where the rule is wrong .* add there "\(.*\)"\.$/\1/p' <<<"$out")"
  directive="${directive/<code>/$code}"
  directive="${directive/<why>/the import has a side effect}"
  sed "1s/\$/  $directive/" "$consumer/app.py" >"$consumer/kept.py"
  expect_stated_fix_passes "the exception, $directive" "$job" kept.py

  (cd "$consumer" && eval "${command/<file>/app.py}") >/dev/null 2>&1
  assert_exit "$job prints a command that repairs the finding" 0 "$?"
  expect_stated_fix_passes 'the command that it prints' "$job" app.py
}

check_stated_format_fix() {
  local job=standards-format-python
  assert_contains "$job says to correct the syntax" "$(stated_text standards-format-python)" \
    'correct the syntax at each file:line'
  printf 'def start(:\n    pass\n' >"$consumer/start.py"
  expect_job_fails 'a syntax error' 'start.py:1:' "$job" start.py
  printf 'def start():\n    pass\n' >"$consumer/start.py"
  expect_stated_fix_passes 'correct syntax' "$job" start.py
}

write_python_floor() {
  printf '[project]\nname = "app"\nversion = "0"\nrequires-python = "%s"\n' "$1" >"$consumer/pyproject.toml"
}

check_python_floor() {
  local floor command job
  printf 'from datetime import datetime, timezone\n\nNOW = datetime.now(timezone.utc)\n' >"$consumer/clock.py"
  for floor in '>=3.10' '<4,>=3.10' '~=3.10.2' '>=3.10, >=3.12'; do
    write_python_floor "$floor"
    run_job standards-lint-python clock.py
    assert_eq "$config config: $floor keeps timezone.utc, which has no shorter form before 3.11 (UP017)" 0 "$rc"
  done

  printf 'project = { name = "app", version = "0", requires-python = ">=3.10" }\n' >"$consumer/pyproject.toml"
  run_job standards-lint-python clock.py
  assert_eq "$config config: an inline project table gives the 3.10 floor" 0 "$rc"

  printf 'print("ready")\n' >"$consumer/ready.py"
  for floor in '>=3.6' '>=3.99'; do
    write_python_floor "$floor"
    for job in standards-lint-python standards-format-python; do
      run_job "$job" ready.py
      assert_eq "$config config: $job accepts $floor, a floor that Ruff does not know" 0 "$rc"
    done
  done

  write_python_floor '>=3.12'
  run_job standards-lint-python clock.py
  assert_nonzero "$config config: >=3.12 reports timezone.utc (UP017)" "$rc"
  command="$(sed -n 's/^Ruff can repair each finding marked \[\*\]: //p' <<<"$out")"
  (cd "$consumer" && eval "${command/<file>/clock.py}") >/dev/null 2>&1
  expect_stated_fix_passes "the command for >=3.12, $command" standards-lint-python clock.py

  for floor in 3.13 3.14; do
    write_python_floor ">=$floor"
    printf 'try:\n    print("ready")\nexcept (OSError, ValueError):\n    print("failed")\n' >"$consumer/caught.py"
    run_job standards-format-python caught.py
    assert_eq "$config config: the format hook accepts the floor $floor" 0 "$rc"
    cp "$consumer/caught.py" "$tmp/caught_$floor.py"
  done
  assert_contains "$config config: >=3.13 keeps the parentheses of except" "$(<"$tmp/caught_3.13.py")" '(OSError, ValueError)'
  assert_not_contains "$config config: >=3.14 formats except for 3.14" "$(<"$tmp/caught_3.14.py")" '(OSError, ValueError)'
}

run_ruff_script() {
  out="$(cd "$consumer" && sh "$root/components/ruff/ruff.sh" "$@" 2>&1)"
  rc=$?
}

check_ruff_script_floor() {
  printf 'from datetime import datetime, timezone\n\nNOW = datetime.now(timezone.utc)\n' >"$consumer/clock.py"
  write_python_floor '>=3.10'
  run_ruff_script check -- clock.py
  assert_eq "$config config: ruff.sh keeps timezone.utc for >=3.10 (UP017)" 0 "$rc"

  write_python_floor '>=3.14'
  printf 'try:\n    print("ready")\nexcept (OSError, ValueError):\n    print("failed")\n' >"$consumer/caught.py"
  run_ruff_script format -- caught.py
  assert_eq "$config config: ruff.sh formats for >=3.14" 0 "$rc"
  assert_not_contains "$config config: ruff.sh formats except for >=3.14" "$(<"$consumer/caught.py")" '(OSError, ValueError)'
}

check_ruff_script_refuses_a_subfolder() {
  mkdir -p "$consumer/sub"
  printf 'print("ready")\n' >"$consumer/sub/ready.py"
  out="$(cd "$consumer/sub" && sh "$root/components/ruff/ruff.sh" check -- ready.py 2>&1)"
  assert_exit "$config config: ruff.sh fails when it is started below the repository root" 1 "$?"
  assert_contains "$config config: ruff.sh names the folder to start it in" "$out" \
    "Fix: run it in $(git -C "$consumer" rev-parse --show-toplevel),"
  run_ruff_script check -- sub/ready.py
  assert_eq "$config config: ruff.sh passes in the folder that it names" 0 "$rc"
}

for config in shared own; do
  mkdir -p "$tmp/two words/$config"
  new_hook_consumer "$tmp/two words/$config"
  [[ "$config" == shared ]] || cp "$ruff_cfg" "$consumer/"
  check_stated_lint_fix
  check_stated_format_fix
  check_python_floor
  check_ruff_script_floor
  check_ruff_script_refuses_a_subfolder
done

[[ $FAILED -eq 0 ]] || exit 1
