#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

good='components/biome/fixtures/good/example.ts'
bad='components/biome/fixtures/bad/violations.ts.txt'
synced_path='.github/standards/biome/biome.json'

command -v biome >/dev/null 2>&1 || skip_suite 'biome not installed'

consumer="$(mktemp -d)" || exit 2
trap 'rm -rf "$consumer"' EXIT
mkdir -p "$consumer/$(dirname "$synced_path")"
cp components/biome/biome.json "$consumer/$synced_path"
cp "$good" "$consumer/good.ts"
cp "$bad" "$consumer/bad.ts"
printf '%s\n' \
  '{' \
  '  "root": true,' \
  "  \"extends\": [\"./$synced_path\"]" \
  '}' >"$consumer/biome.json"

lint() { biome ci --config-path="$consumer/$1" --error-on-warnings "$consumer/$2" 2>&1; }

lint biome.json good.ts >/dev/null
assert_exit 'good fixture lints and formats clean' 0 "$?"

out="$(lint biome.json bad.ts)"
assert_exit 'bad fixture exits 1' 1 "$?"
assert_contains 'bad fixture reports console use (noConsole)' "$out" 'noConsole'
assert_contains 'bad fixture reports floating promise (noFloatingPromises)' "$out" 'noFloatingPromises'
assert_contains 'bad fixture reports negated condition with else (noNegationElse)' "$out" 'noNegationElse'
assert_contains 'bad fixture reports non-exhaustive switch (useExhaustiveSwitchCases)' "$out" 'useExhaustiveSwitchCases'

cp components/biome/biome-complexity.json "$consumer/$(dirname "$synced_path")/biome-complexity.json"
printf '%s\n' \
  '{' \
  '  "root": true,' \
  '  "extends": [' \
  "    \"./$synced_path\"," \
  '    "./.github/standards/biome/biome-complexity.json"' \
  '  ]' \
  '}' >"$consumer/biome-strict.json"
cat >"$consumer/many-params.ts" <<'EOF'
export function compute(a: number, b: number, c: number, d: number, e: number, f: number): number {
  return a + b + c + d + e + f;
}
EOF
cat >"$consumer/strict-violations.ts" <<'EOF'
export async function processAll(items: string[], flag: boolean): Promise<number> {
  if (flag) return 42;
  for (const item of items) {
    await Promise.resolve(item);
  }
  return 0;
}
EOF
cat >"$consumer/sample.test.ts" <<'EOF'
export function verifyMagicAllowedInTests(value: number): boolean {
  return value === 42;
}
EOF
lint biome-strict.json good.ts >/dev/null
assert_exit 'good fixture passes biome-complexity preset' 0 "$?"
lint biome-strict.json sample.test.ts >/dev/null
assert_exit 'test files are exempt from noMagicNumbers' 0 "$?"
out="$(lint biome-strict.json many-params.ts)"
assert_exit 'six-parameter function fails biome-complexity preset' 1 "$?"
assert_contains 'biome-complexity reports useMaxParams' "$out" 'useMaxParams'
out="$(lint biome-strict.json strict-violations.ts)"
assert_exit 'strict violations fail biome-complexity preset' 1 "$?"
assert_contains 'biome-complexity reports useBlockStatements' "$out" 'useBlockStatements'
assert_contains 'biome-complexity reports noMagicNumbers' "$out" 'noMagicNumbers'
assert_contains 'biome-complexity reports noAwaitInLoops' "$out" 'noAwaitInLoops'

[[ $FAILED -eq 0 ]] || exit 1
