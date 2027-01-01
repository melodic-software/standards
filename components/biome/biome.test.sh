#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

good='components/biome/fixtures/good/example.ts'
bad='components/biome/fixtures/bad/violations.ts.txt'
shared_path='shared/biome.json'

command -v biome >/dev/null 2>&1 || skip_suite 'biome not installed'

consumer="$(mktemp -d)" || exit 2
trap 'rm -rf "$consumer"' EXIT
mkdir -p "$consumer/$(dirname "$shared_path")"
cp components/biome/biome.json "$consumer/$shared_path"
cp "$good" "$consumer/good.ts"
cp "$bad" "$consumer/bad.ts"
printf '%s\n' \
  '{' \
  '  "root": true,' \
  "  \"extends\": [\"./$shared_path\"]" \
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

printf 'console.error("failed");\nconsole.warn("slow");\n' >"$consumer/diagnostics.ts"
lint biome.json diagnostics.ts >/dev/null
assert_exit 'console.error and console.warn pass' 0 "$?"
for method in log info debug; do
  printf 'console.%s("result");\n' "$method" >"$consumer/result.ts"
  out="$(lint biome.json result.ts)"
  assert_exit "console.$method fails" 1 "$?"
  assert_contains "console.$method is reported by noConsole" "$out" 'noConsole'
done

printf '{\n    "version": 1\n}' | tee "$consumer/packages.lock.json" >"$consumer/settings.json"
lint biome.json packages.lock.json >/dev/null
assert_exit 'the layout that NuGet restore writes passes' 0 "$?"
lint biome.json settings.json >/dev/null
assert_exit 'the same layout fails in any other JSON file' 1 "$?"

assert_reported() {
  printf '%s\n' "$3" >"$consumer/planted.ts"
  out="$(biome lint --config-path="$consumer/biome.json" "$consumer/planted.ts" 2>&1)"
  assert_exit "$1 fails without --error-on-warnings" 1 "$?"
  assert_contains "$1 is reported by $2" "$out" "$2"
}
assert_reported 'the any type' noExplicitAny 'export function id(value: any): unknown {
  return value;
}'
assert_reported 'an unused import' noUnusedImports 'import { greet } from "./good.ts";

export const answer = 42;'
assert_reported 'an unused variable' noUnusedVariables 'const left = 1;
export const answer = 42;'
assert_reported 'an unused private member' noUnusedPrivateClassMembers 'export class Counter {
  #left = 1;
  value = 2;
}'
assert_reported 'an undeclared variable' noUndeclaredVariables 'export const broken = (): number => missingValue + 1;'
printf '%s\n' \
  'export const stack = new AsyncDisposableStack();' \
  'export const syncStack = new DisposableStack();' \
  'export const err = new SuppressedError(new Error("a"), new Error("b"), "suppressed");' >"$consumer/disposable-globals.ts"
lint biome.json disposable-globals.ts >/dev/null
assert_exit 'AsyncDisposableStack, DisposableStack, and SuppressedError pass noUndeclaredVariables' 0 "$?"
assert_reported 'a constant binary expression' noConstantBinaryExpressions 'export const check = (value: string): string => "a" ?? value;'
assert_reported 'an untyped empty array with an evolving type' noEvolvingTypes 'export const collect = (): number[] => {
  const items = [];
  items.push(1);
  return items;
};'
assert_reported 'a variable without a type and a value' noEvolvingTypes 'export const pick = (large: boolean): number => {
  let size;
  if (large) {
    size = 2;
  } else {
    size = 1;
  }
  return size;
};'
printf 'export const collect = (): number[] => {\n  const items: number[] = [];\n  items.push(1);\n  return items;\n};\n' >"$consumer/typed-array.ts"
lint biome.json typed-array.ts >/dev/null
assert_exit 'an explicitly typed empty array passes noEvolvingTypes' 0 "$?"
printf '/** @private */\nexport const secret = 1;\n' >"$consumer/private-export.ts"
printf 'import { secret } from "./private-export.ts";\nexport const exposed = secret;\n' >"$consumer/private-consumer.ts"
out="$(biome lint --config-path="$consumer/biome.json" "$consumer/private-consumer.ts" 2>&1)"
assert_exit 'importing a @private export fails' 1 "$?"
assert_contains 'importing a @private export is reported by noPrivateImports' "$out" 'noPrivateImports'
assert_reported 'legacy __dirname global in TypeScript' noGlobalDirnameFilename 'export const here = (): string => __dirname;'
printf 'export const here = () => __dirname;\n' >"$consumer/legacy.mjs"
out="$(biome lint --config-path="$consumer/biome.json" "$consumer/legacy.mjs" 2>&1)"
assert_exit 'legacy __dirname global in .mjs fails' 1 "$?"
assert_contains 'legacy __dirname global in .mjs is reported by noGlobalDirnameFilename' "$out" 'noGlobalDirnameFilename'
printf 'module.exports = { here: () => __dirname };\n' >"$consumer/legacy.cjs"
lint biome.json legacy.cjs >/dev/null
assert_exit 'CommonJS __dirname global in .cjs passes' 0 "$?"
printf 'module.exports = { here: () => __dirname };\n' >"$consumer/legacy.js"
lint biome.json legacy.js >/dev/null
assert_exit 'CommonJS __dirname global in .js passes' 0 "$?"

printf 'export function fit(width: number): number {\n  return width;\n}\nexport const sized = fit(10);\n' >"$consumer/layout.ts"
lint biome.json layout.ts >/dev/null
assert_exit 'fit() helper in non-test code is not flagged by noFocusedTests' 0 "$?"
printf 'declare function fit(name: string, fn: () => void): void;\nfit("only this", () => {});\n' >"$consumer/layout.test.ts"
out="$(biome lint --config-path="$consumer/biome.json" "$consumer/layout.test.ts" 2>&1)"
assert_exit 'focused test in *.test.ts fails' 1 "$?"
assert_contains 'focused test in *.test.ts is reported by noFocusedTests' "$out" 'noFocusedTests'

printf '{\n  "dependencies": { "demo": "1.0.0" },\n  "devDependencies": { "demo": "1.0.0" }\n}\n' >"$consumer/package.json"
out="$(biome lint --config-path="$consumer/biome.json" "$consumer/package.json" 2>&1)"
assert_exit 'duplicate dependency across dependencies and devDependencies fails' 1 "$?"
assert_contains 'duplicate dependency is reported by noDuplicateDependencies' "$out" 'noDuplicateDependencies'
rm -f "$consumer/package.json"

assert_reported 'an export that every importer sees change' noMutableExports 'let count = 0;
export const add = (): number => {
  count += 1;
  return count;
};
export { count };'
printf 'let count = 0;\nexport const add = (): number => {\n  count += 1;\n  return count;\n};\n' >"$consumer/counter.ts"
lint biome.json counter.ts >/dev/null
assert_exit 'state that a module keeps to itself passes' 0 "$?"

assert_reported 'a browser function that the file does not declare' noRestrictedGlobals 'print("done");'
printf '%s\n' \
  'import { open } from "node:fs/promises";' \
  '' \
  'export const print = (text: string): boolean => process.stdout.write(text);' \
  'print(location.href);' \
  'window.print();' \
  'export const file = await open("notes.txt");' >"$consumer/declared.ts"
lint biome.json declared.ts >/dev/null
assert_exit 'a declared or imported name, window.print and location pass' 0 "$?"

printf 'import { two } from "./cycle-b.ts";\n\nexport const one = (): number => two();\n' >"$consumer/cycle-a.ts"
printf 'import { one } from "./cycle-a.ts";\n\nexport const two = (): number => one();\n' >"$consumer/cycle-b.ts"
out="$(lint biome.json cycle-a.ts)"
assert_exit 'an import cycle fails' 1 "$?"
assert_contains 'an import cycle is reported by noImportCycles' "$out" 'noImportCycles'
printf 'export const two = (): number => 2;\n' >"$consumer/cycle-b.ts"
lint biome.json cycle-a.ts >/dev/null
assert_exit 'the same import without a way back passes' 0 "$?"

mkdir -p "$consumer/src/client"
cp "$consumer/diagnostics.ts" "$consumer/src/client/"
awk '/^```json$/ { block = ""; next } /^```$/ { if (block ~ /"allow": \[\]/) print block; block = ""; next } { block = block $0 "\n" }' \
  components/biome/README.md |
  jq --arg shared "./$shared_path" '. + { root: true, extends: [$shared] }' >"$consumer/biome-strict-console.json"
out="$(lint biome-strict-console.json src/client/diagnostics.ts)"
assert_exit 'the documented strict form blocks console.error in browser code' 1 "$?"
assert_contains 'the documented strict form is reported by noConsole' "$out" 'noConsole'
lint biome-strict-console.json diagnostics.ts >/dev/null
assert_exit 'the documented strict form leaves other files alone' 0 "$?"

mkdir -p "$consumer/src/core" "$consumer/src/adapters"
awk '/^```json$/ { block = ""; next } /^```$/ { if (block ~ /"noRestrictedImports"/) print block; block = ""; next } { block = block $0 "\n" }' \
  components/biome/README.md |
  jq --arg shared "./$shared_path" '. + { root: true, extends: [$shared] }' >"$consumer/biome-boundaries.json"
printf 'export { clock } from "../adapters/clock.ts";\n' >"$consumer/src/core/own-adapter.ts"
printf 'export { readFile } from "node:fs/promises";\n' | tee "$consumer/src/core/file.ts" "$consumer/src/core/file.test.ts" >"$consumer/src/adapters/clock.ts"
printf 'export { rule } from "./rule.ts";\n' >"$consumer/src/core/allowed.ts"
printf 'export { readFileSync } from "node:fs";\n' >"$consumer/src/core/plain-module.ts"
for planted in own-adapter file plain-module; do
  out="$(lint biome-boundaries.json "src/core/$planted.ts")"
  assert_exit "the documented import boundary refuses core/$planted.ts" 1 "$?"
  assert_contains "the documented import boundary names its reason for core/$planted.ts" "$out" 'Core reads and writes nothing.'
done
for allowed in core/allowed core/file.test adapters/clock; do
  lint biome-boundaries.json "src/$allowed.ts" >/dev/null
  assert_exit "the documented import boundary lets $allowed.ts pass" 0 "$?"
done

cp components/biome/biome-complexity.json "$consumer/$(dirname "$shared_path")/biome-complexity.json"
printf '%s\n' \
  '{' \
  '  "root": true,' \
  '  "extends": [' \
  "    \"./$shared_path\"," \
  '    "./shared/biome-complexity.json"' \
  '  ]' \
  '}' >"$consumer/biome-complexity-test.json"
cat >"$consumer/many-params.ts" <<'EOF'
export function compute(a: number, b: number, c: number, d: number, e: number, f: number): number {
  return a + b + c + d + e + f;
}
EOF
cat >"$consumer/other-rules.ts" <<'EOF'
export async function processAll(items: string[], flag: boolean, count: number): Promise<number> {
  if (flag) return 42;
  count = 1;
  for (const item of items) {
    await Promise.resolve(item);
  }
  return count;
}
EOF
lint biome-complexity-test.json good.ts >/dev/null
assert_exit 'good fixture passes biome-complexity preset' 0 "$?"
lint biome-complexity-test.json other-rules.ts >/dev/null
assert_exit 'biome-complexity preset stays scoped to complexity and arity (does not trip consumer ceilings)' 0 "$?"
out="$(lint biome-complexity-test.json many-params.ts)"
assert_exit 'six-parameter function fails biome-complexity preset' 1 "$?"
assert_contains 'biome-complexity reports useMaxParams' "$out" 'useMaxParams'

layered="$consumer/layered"
make_repo "$layered"
mkdir -p "$layered/src" "$layered/vendor"
printf '{ "files": { "includes": ["**", "!vendor"] } }\n' >"$layered/biome.json"
printf '{}\n' >"$layered/automation.json"
cp "$consumer/many-params.ts" "$consumer/result.ts" "$layered/src/"
cp "$consumer/many-params.ts" "$layered/vendor/"
printf 'export function id(value: number): number {\n    return value;\n}\n' | tee "$layered/src/id.ts" >"$layered/vendor/id.ts"
biome_sh() { (cd "$layered" && sh "$root/components/biome/biome.sh" "$@" 2>&1); }

out="$(biome_sh check --error-on-warnings -- src/many-params.ts src/result.ts)"
assert_exit 'biome.sh checks a repository whose biome.json holds only a file list' 1 "$?"
assert_contains 'biome.sh adds the shared rules' "$out" 'noConsole'
assert_contains 'biome.sh adds the complexity limits' "$out" 'useMaxParams'
biome_sh check --error-on-warnings -- vendor/many-params.ts >/dev/null
assert_exit 'biome.sh skips a file that biome.json leaves out' 0 "$?"
biome_sh format --write -- src/id.ts vendor/id.ts >/dev/null
assert_exit 'biome.sh formats' 0 "$?"
assert_eq 'biome.sh formats with the shared indent' '  return value;' "$(sed -n 2p "$layered/src/id.ts")"
assert_eq 'biome.sh leaves a file that biome.json leaves out alone' '    return value;' "$(sed -n 2p "$layered/vendor/id.ts")"
printf 'export const size = { width: 1, height: 2 };\n' >"$layered/src/joined.ts"
printf 'export const size = {\n  width: 1,\n  height: 2,\n};\n' >"$layered/src/split.ts"
biome_sh format --write -- src/joined.ts src/split.ts >/dev/null
assert_eq 'biome.sh gives the same code one layout, however it was laid out before' \
  "$(<"$layered/src/joined.ts")" "$(<"$layered/src/split.ts")"
assert_eq 'biome.sh removes its configuration' '' "$(find "$layered/.git" -name 'biome-hook.*')"

out="$(cd "$layered/src" && sh "$root/components/biome/biome.sh" check -- id.ts 2>&1)"
assert_exit 'biome.sh fails when it is started below the repository root' 1 "$?"
assert_contains 'biome.sh names the folder to start it in' "$out" "Fix: run it in $(git -C "$layered" rev-parse --show-toplevel),"

printf '{ "checks": { "runChecks": { "biome": false } } }\n' >"$layered/automation.json"
out="$(biome_sh check --error-on-warnings -- src/many-params.ts src/result.ts)"
assert_not_contains 'biome.sh follows an automation.json that is not staged' "$out" 'useMaxParams'
printf '{}\n' >"$layered/automation.json"

printf '{ "checks": { "staticAnalysis": { "tools": { "biome": { "exclude": [
  { "glob": "src/**", "reason": "a copy" }] } } } } }\n' >"$layered/automation.json"
biome_sh check --error-on-warnings -- src/many-params.ts >/dev/null
assert_exit 'biome.sh leaves out a file that automation.json excludes, also when that is not staged' 0 "$?"
git -C "$layered" add automation.json
printf '{}\n' >"$layered/automation.json"
biome_sh check --error-on-warnings -- src/many-params.ts >/dev/null
assert_exit 'biome.sh checks a file again when its exclusion is gone, also when that is not staged' 1 "$?"
git -C "$layered" add automation.json

tools_without_biome="$consumer/tools-without-biome"
mkdir "$tools_without_biome"
for tool in dirname git node sh; do
  ln -s "$(command -v "$tool")" "$tools_without_biome/$tool"
done
git -C "$layered" config checks.skipmissing biome
for agent in 0 1; do
  out="$(CLAUDECODE=$agent AI_AGENT='' PATH="$tools_without_biome" biome_sh check -- src/id.ts)"
  assert_exit "biome.sh fails without Biome (CLAUDECODE=$agent)" 1 "$?"
  assert_contains "biome.sh says how to get Biome (CLAUDECODE=$agent)" "$out" 'biome is missing, so nothing was checked. Fix: '
done

installed_biome="$(biome --version | sed 's/^Version: *//')"
printf '{ "devDependencies": { "@biomejs/biome": "%s" } }\n' "$installed_biome" >"$layered/package.json"
biome_sh check -- src/id.ts >/dev/null
assert_exit 'biome.sh runs the version that package.json pins, also without node_modules' 0 "$?"
printf '{ "devDependencies": { "@biomejs/biome": "0.0.1" } }\n' >"$layered/package.json"
out="$(biome_sh check -- src/id.ts)"
assert_exit 'biome.sh refuses another version than package.json pins' 1 "$?"
assert_contains 'biome.sh names both versions and the fix' "$out" "Biome $installed_biome (biome), but package.json pins 0.0.1. Run: npm ci"

printf '{ "devDependencies": { "@biomejs/biome": "^2.0.0" } }\n' >"$layered/package.json"
biome_sh check -- src/id.ts >/dev/null
assert_exit 'biome.sh leaves a version range to the lockfile' 0 "$?"

awk '/^```json$/ { block = ""; next } /^```$/ { if (block ~ /"scripts"/) print block; block = ""; next } { block = block $0 "\n" }' \
  components/biome/README.md |
  jq --arg version "$installed_biome" '. + { devDependencies: { "@biomejs/biome": $version } }' >"$layered/package.json"
mkdir -p "$layered/node_modules/@biomejs/biome" "$layered/node_modules/.bin"
printf '{ "name": "@biomejs/biome", "version": "%s" }\n' "$installed_biome" >"$layered/node_modules/@biomejs/biome/package.json"
ln -s "$(command -v biome)" "$layered/node_modules/.bin/biome"
npm_run() { (cd "$layered" && env -u STANDARDS_DIR npm run --silent "$@" 2>&1); }

out="$(npm_run lint -- src/many-params.ts)"
assert_nonzero 'the documented npm scripts fail without a checkout' "$?"
assert_contains 'the documented npm scripts name the missing file' "$out" 'info/lefthook-remotes/standards-main/components/biome/biome.sh'
mkdir -p "$layered/.git/info/lefthook-remotes"
ln -s "$root" "$layered/.git/info/lefthook-remotes/standards-main"
out="$(npm_run lint -- src/many-params.ts)"
assert_nonzero 'the documented npm scripts fail on a finding' "$?"
assert_contains 'the documented npm scripts use the shared rules' "$out" 'useMaxParams'
printf 'export function id(value: number): number {\n    return value;\n}\n' >"$layered/src/id.ts"
npm_run lint:fix -- src/id.ts >/dev/null
assert_exit 'the documented lint:fix succeeds' 0 "$?"
assert_eq 'the documented lint:fix writes' '  return value;' "$(sed -n 2p "$layered/src/id.ts")"
rm "$layered/.git/info/lefthook-remotes/standards-main"
out="$(cd "$layered" && STANDARDS_DIR="$root" npm run --silent lint -- src/many-params.ts 2>&1)"
assert_contains 'the documented npm scripts read STANDARDS_DIR where no hooks are installed' "$out" 'useMaxParams'

[[ $FAILED -eq 0 ]] || exit 1
