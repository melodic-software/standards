#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

ruff_cfg='ruff.toml'
good='components/ruff/fixtures/good/example.py'
bad_src='components/ruff/fixtures/bad/violations.py.txt'

command -v ruff >/dev/null 2>&1 || skip_suite 'ruff not installed'

tmp="$(mktemp -d)"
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
  printf 'def grade(value: int) -> int:\n' >"$file"
  for ((branch = 1; branch < complexity; branch++)); do
    printf '    if value == %s:\n        value += 1\n' "$branch" >>"$file"
  done
  printf '    return value\n' >>"$file"
}

remote="$tmp/info/lefthook-remotes/standards"
mkdir -p "$remote/.lefthook/pre-commit" "$remote/components/lefthook" "$tmp/unconfigured/tests" "$tmp/unconfigured/package/tests"
cp "$ruff_cfg" "$remote/ruff.toml"
cp .lefthook/pre-commit/standards-lint-python.sh "$remote/.lefthook/pre-commit/"
cp -R components/lefthook/lib "$remote/components/lefthook/"
hook="$remote/.lefthook/pre-commit/standards-lint-python.sh"

write_function_with_complexity 11 "$tmp/below_limit.py"
write_function_with_complexity 13 "$tmp/above_limit.py"
cp "$tmp/many_args.py" "$tmp/below_limit.py" "$tmp/above_limit.py" "$tmp/unconfigured/"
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
    "$(sh "$hook" above_limit.py 2>&1)" 'For C901 and PLR0913, raising a limit'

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
  sh "$hook" tests/marked.py >/dev/null 2>&1
  assert_exit "$consumer hook keeps an unneeded S603 noqa valid (RUF100)" 0 "$?"
done
cd "$root" || exit 1

ruff check --config "$complexity_cfg" "$tmp/below_limit.py" >/dev/null 2>&1
assert_exit 'ruff-complexity preset accepts complexity 11' 0 "$?"
out="$(ruff check --config "$complexity_cfg" --output-format json "$tmp/above_limit.py" 2>&1)"
assert_contains 'ruff-complexity preset reports complexity 13 (C901)' "$out" '"C901"'

[[ $FAILED -eq 0 ]] || exit 1
