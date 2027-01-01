#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in node ty; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"
for component in preflight-providers ty; do
  cp -R "$root/components/$component" "$remote/components/"
done

job=standards-ty
assert_contains "$job says to correct the type" "$(stated_text standards-ty)" 'Correct the type at each file:line above'

write_app() {
  printf 'import asyncio\n\n\nasync def size(text: str) -> int:\n    await asyncio.sleep(0)\n    return len(text)\n\n\n%s\n' "$1" >"$consumer/app.py"
}

write_app 'asyncio.run(size(1))'
expect_job_fails 'a wrong argument' 'app.py:9: [invalid-argument-type]' "$job" app.py
write_app 'asyncio.run(size("a"))'
expect_stated_fix_passes 'the right argument' "$job" app.py

write_app 'async def main() -> None:
    size("a")'
expect_job_fails 'a coroutine that nothing awaits' 'app.py:10: [unused-coroutine]' "$job" app.py
write_app 'async def main() -> None:
    await size("a")'
expect_stated_fix_passes 'an awaited coroutine' "$job" app.py

write_app 'def first(rows: list) -> int:
    return len(rows)'
expect_job_fails 'a container without the type of its content' 'app.py:9: [missing-type-argument]' "$job" app.py
write_app 'def first(rows: list[str]) -> int:
    return len(rows)'
expect_stated_fix_passes 'a container with the type of its content' "$job" app.py

matches_on='def show(flag: bool) -> None:
    match flag:
        case True:
            print("on")'
write_app "$matches_on"
expect_job_fails 'a match that misses a case' 'app.py:10: [non-exhaustive-match]' "$job" app.py
write_app "$matches_on
        case False:
            print(\"off\")"
expect_stated_fix_passes 'a match with every case' "$job" app.py

shows_on='def show(flag: bool) -> None:
    if flag is True:
        print("on")'
write_app "$shows_on
    elif flag is False:
        print(\"off\")"
expect_job_fails 'a condition that is always true' 'app.py:12: [redundant-condition-strict]' "$job" app.py
write_app "$shows_on
    else:
        print(\"off\")"
expect_stated_fix_passes 'an else for the last case' "$job" app.py

mkdir -p "$consumer/pinned"
printf 'example-package==1.0.0\n' >"$consumer/pinned/requirements.txt"
printf 'import example_package\n' >"$consumer/pinned/client.py"
expect_stated_fix_passes 'an import of a pinned package that is not installed' "$job" pinned/client.py
printf 'import example_package\n\nsize: int = "a"\n' >"$consumer/pinned/client.py"
expect_job_fails 'a wrong type beside an import that was not checked' 'pinned/client.py:3: [invalid-assignment]' "$job" pinned/client.py
printf 'import missing_module\n' >"$consumer/app.py"
expect_job_fails 'an import that no file pins' 'app.py:1: [import-not-found]' "$job" app.py
write_app 'asyncio.run(size("a"))'

mkdir -p "$consumer/fixtures"
printf 'size: int = "a"\n' | tee "$consumer/old.py" >"$consumer/fixtures/broken.py"
expect_stated_fix_passes 'a mistake in a file that is not staged' "$job" app.py
expect_stated_fix_passes 'a folder that CI leaves out' "$job" fixtures/broken.py

write_app 'asyncio.run(size(1))'
printf '{ "checks": { "staticAnalysis": { "tools": { "ty": { "enabled": false } } } } }\n' >"$consumer/automation.json"
expect_job_fails 'a mistake while an uncommitted setting switches ty off' 'app.py:9: [invalid-argument-type]' "$job" app.py
rm "$consumer/automation.json"
git -C "$consumer" rm -q --cached automation.json
expect_job_fails 'a mistake in a repository without settings' 'app.py:9: [invalid-argument-type]' "$job" app.py

[[ $FAILED -eq 0 ]] || exit 1
