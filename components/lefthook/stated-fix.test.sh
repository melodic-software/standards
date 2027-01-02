#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"

for tool in biome jq markdownlint-cli2 node shellcheck; do
  command -v "$tool" >/dev/null 2>&1 || skip_suite "$tool not installed"
done

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
new_hook_consumer "$work"

add_stand_in shfmt 'bash -n "${@: -1}"'
add_stand_in gofmt '! grep -Hn "^func {" "${@: -1}"'
add_language_stand_ins

check_exec_bit() {
  local job=standards-exec-bit script="it's \$(touch ran) \"me\".sh" text command directive
  text="$(stated_text standards-exec-bit)"
  assert_contains "$job says to run the command that it prints" "$text" 'Run each command above.'
  printf '#!/bin/sh\n' >"$consumer/$script"
  expect_job_fails 'a script without the mode' "$script: " "$job" "$script"
  assert_contains "$job names skipping it as not a fix" "$out" 'Not a fix: skipping this hook.'
  command="$(sed -n 's/.* Fix: run "\(.*\)", then commit\..*/\1/p' <<<"$out")"
  (cd "$consumer" && eval "$command")
  expect_stated_fix_passes 'the command that it prints, after git add' "$job" "$script"
  assert_file_absent "$job quotes a file name that holds a command" "$consumer/ran"

  directive="$(sed -n "s/.*only source the file, replace its shebang line with '\([^']*\)'.* and stage it instead.*/\1/p" <<<"$text")"
  printf '#!/bin/sh\nx=1\n' >"$consumer/sourced.sh"
  expect_job_fails 'a sourced file' 'sourced.sh: ' "$job" sourced.sh
  printf '%s\nx=1\necho "$x"\n' "$directive" >"$consumer/sourced.sh"
  expect_stated_fix_passes "$directive in place of the shebang" "$job" sourced.sh
  expect_stated_fix_passes "$directive in place of the shebang" standards-lint-shell sourced.sh
}
check_exec_bit

check_max_file_lines() {
  local job=standards-max-file-lines
  assert_contains "$job says to move a part out" "$(stated_text standards-max-file-lines)" \
    'Move one cohesive part of each file above into its own new file'
  seq 1010 >"$consumer/numbers.txt"
  expect_job_fails 'a file over the cap' 'numbers.txt:1001: ' "$job" numbers.txt
  seq 1000 >"$consumer/numbers.txt"
  seq 1001 1010 >"$consumer/numbers-over-a-thousand.txt"
  expect_stated_fix_passes 'one part in its own file' "$job" numbers.txt numbers-over-a-thousand.txt
}
check_max_file_lines

check_markdown_existence() {
  local job=standards-markdown-existence
  assert_contains "$job says where the content goes" "$(stated_text standards-markdown-existence)" \
    'Put each decision in an ADR'
  printf 'x\n' >"$consumer/design.md"
  assert_file_absent "$job starts without its settings" "$consumer/.github/markdown-existence.json"
  run_job "$job" design.md
  assert_eq "$job does nothing in a repository without its settings" 0 "$rc"
  mkdir -p "$consumer/.github"
  printf '{ "schemaVersion": 1, "allow": [] }\n' >"$consumer/.github/markdown-existence.json"
  expect_job_fails 'a new page' 'design.md: markdown-existence' "$job" design.md
  mkdir -p "$consumer/docs/adr"
  mv "$consumer/design.md" "$consumer/docs/adr/0001-design.md"
  expect_stated_fix_passes 'the decision in an ADR' "$job" docs/adr/0001-design.md
  rm -r "$consumer/.github/markdown-existence.json" "$consumer/docs"
}
check_markdown_existence

check_lint_shell() {
  local job=standards-lint-shell text bash_shebang directive first_command sh_directive
  text="$(stated_text standards-lint-shell)"
  assert_eq 'both ShellCheck jobs state the same fix' "$text" "$(stated_text standards-lint-shell-extensionless)"
  assert_contains "$job says to fix the code" "$text" 'Fix the code at each file:line above'

  printf '#!/usr/bin/env bash\necho $1\n' >"$consumer/say.sh"
  expect_job_fails 'an unquoted variable' 'say.sh:2:' "$job" say.sh
  directive="$(sed -n "s/.* put '\(# shellcheck disable=[^']*\)' above it.*/\1/p" <<<"$text")"
  directive="${directive/<number>/2086}"
  directive="${directive/<why>/the words must split}"
  printf '#!/usr/bin/env bash\necho start\necho $1\n' >"$consumer/say.sh"
  insert_line "$consumer/say.sh" 3 "$directive"
  expect_stated_fix_passes "the exception, $directive" "$job" say.sh
  printf 'echo $2\n' >>"$consumer/say.sh"
  expect_job_fails 'the same finding below the excepted line' 'say.sh:5:' "$job" say.sh

  first_command="$(sed -n "s/.* there put the command '\([^']*\)' before it.*/\1/p" <<<"$text")"
  printf '#!/usr/bin/env bash\n%s\n%s\necho $1\n' "$first_command" "$directive" >"$consumer/say.sh"
  expect_stated_fix_passes "the exception for the first command, after $first_command" "$job" say.sh
  printf 'echo $2\n' >>"$consumer/say.sh"
  expect_job_fails 'the same finding below the excepted first command' 'say.sh:5:' "$job" say.sh
  printf '#!/usr/bin/env bash\necho "$1"\n' >"$consumer/say.sh"
  expect_stated_fix_passes 'a quoted variable' "$job" say.sh

  printf '#!/bin/sh\nif [[ $1 == a ]]; then\n  echo a\nfi\n' >"$consumer/posix"
  expect_job_fails '[[ ]] in an sh script' 'posix:2:' "$job-extensionless" posix
  assert_contains "$job reports it as an SC3<number> finding" "$out" 'SC3010'
  bash_shebang="$(sed -n "s/.* change the shebang to '\([^']*\)' and delete any .*/\1/p" <<<"$text")"
  sh_directive="$(sed -n "s/.* delete any '\([^']*\)' line\..*/\1/p" <<<"$text")"
  printf '%s\nif [[ $1 == a ]]; then\n  echo a\nfi\n' "$bash_shebang" >"$consumer/posix"
  expect_stated_fix_passes "the shebang $bash_shebang" "$job-extensionless" posix
  insert_line "$consumer/posix" 2 "$sh_directive"
  expect_job_fails "$sh_directive left below that shebang" 'posix:3:' "$job-extensionless" posix
  printf '#!/bin/sh\nif [ "$1" = a ]; then\n  echo a\nfi\n' >"$consumer/posix"
  expect_stated_fix_passes '[ ], which sh has' "$job-extensionless" posix

  directive="$(sed -n "s/.* only source needs '\([^']*\)' on line 1.*/\1/p" <<<"$text")"
  printf 'x=1\necho "$x"\n' >"$consumer/sourced.sh"
  expect_job_fails 'a sourced file without a dialect' 'sourced.sh:1:' "$job" sourced.sh
  insert_line "$consumer/sourced.sh" 1 "$directive"
  expect_stated_fix_passes "$directive on line 1" "$job" sourced.sh
}
check_lint_shell

expect_biome_exception_passes() {
  local file="$1" number="$2" rule="$3" form="$4" directive
  directive="$(sed -n "s/.* put '\(biome-ignore [^']*\)' in a comment above it.*/\1/p" <<<"$text")"
  directive="${directive/<group>\/<rule>/$rule}"
  directive="${directive/<why>/the rule is wrong here}"
  assert_contains "$job gives the comment form for $file" "$text" "'$form' $5"
  expect_job_fails "a finding in $file" "$file:$number:" "$job" "$file"
  insert_line "$consumer/$file" "$number" "${form/.../"$directive"}"
  expect_stated_fix_passes "the exception, ${form/.../"$directive"}" "$job" "$file"
}

check_lint_js() {
  local job=standards-lint-js text explain rule duplicate_key='{\n  "a": 1,\n  "a": 2\n}\n'
  text="$(stated_text standards-lint-js)"
  explain="$(sed -n "s/.*'\(biome explain\) <rule>' explains.*/\1/p" <<<"$text")"

  printf '/[]/.test("a");\n' >"$consumer/empty.js"
  expect_job_fails 'an empty character class' 'empty.js:1:' "$job" empty.js
  rule="$(sed -n 's|.*empty\.js:1: \[lint/[a-z]*/\([A-Za-z0-9]*\)\].*|\1|p' <<<"$out")"
  assert_contains "$explain $rule explains the rule that failed" "$($explain "$rule" 2>&1)" \
    'lint/correctness/noEmptyCharacterClassInRegex'

  printf 'console.log("ready");\n' >"$consumer/app.js"
  expect_biome_exception_passes app.js 1 suspicious/noConsole '// ...' 'in JavaScript, TypeScript and .jsonc'
  printf 'export const ready = true;\n' >"$consumer/app.js"
  expect_stated_fix_passes 'changed code' "$job" app.js

  printf '%b' "$duplicate_key" >"$consumer/data.jsonc"
  expect_biome_exception_passes data.jsonc 2 suspicious/noDuplicateObjectKeys '// ...' 'in JavaScript, TypeScript and .jsonc'
  printf 'a {\n  colr: blue;\n}\n' >"$consumer/page.css"
  expect_biome_exception_passes page.css 2 correctness/noUnknownProperty '/* ... */' 'in CSS'
  printf 'export const View = () => (\n  <div>\n    <img src="a.png" />\n  </div>\n);\n' >"$consumer/View.tsx"
  expect_biome_exception_passes View.tsx 3 a11y/useAltText '{/* ... */}' 'between JSX tags'
  printf '<main>\n  <img src="a.png">\n</main>\n' >"$consumer/page.html"
  expect_biome_exception_passes page.html 2 a11y/useAltText '<!-- ... -->' 'between HTML or SVG tags'
  printf '<svg xmlns="http://www.w3.org/2000/svg">\n  <path d="M0 0h1v1z" />\n</svg>\n' >"$consumer/icon.svg"
  expect_biome_exception_passes icon.svg 1 a11y/noSvgWithoutTitle '<!-- ... -->' 'between HTML or SVG tags'

  assert_contains "$job offers no comment for plain .json" "$text" 'plain .json allows none'
  printf '%b' "$duplicate_key" >"$consumer/data.json"
  insert_line "$consumer/data.json" 2 '// a comment'
  expect_job_fails 'a comment in plain .json' 'data.json:2:' "$job" data.json

  assert_contains "$job allows no ignore for the complexity rules" "$text" \
    'Not a fix: an ignore for noExcessiveCognitiveComplexity or useMaxParams,'
  printf 'export const add = (a, b, c, d, e, f) => a + b + c + d + e + f;\n' >"$consumer/add.js"
  expect_job_fails 'too many parameters' 'lint/complexity/useMaxParams' "$job" add.js
  printf 'export const add = ({ a, b, c, d, e, f }) => a + b + c + d + e + f;\n' >"$consumer/add.js"
  expect_stated_fix_passes 'the arguments in one object' "$job" add.js
}
check_lint_js

check_format_markdown() {
  local job=standards-format-markdown
  assert_contains "$job says to correct each line" "$(stated_text standards-format-markdown)" \
    'Correct the Markdown at each file:line above, which markdownlint could not repair'
  printf '# Title\n\n![](chart.png)\n' >"$consumer/page.md"
  expect_job_fails 'an image without text' 'page.md:3' "$job" page.md
  printf '# Title\n\n![Growth](chart.png)\n' >"$consumer/page.md"
  expect_stated_fix_passes 'an image with text' "$job" page.md
}
check_format_markdown

check_formatter() {
  local job="$1" file="$2" broken="$3" correct="$4"
  assert_contains "$job says to correct the syntax" "$5" 'correct the syntax at each file:line'
  printf '%b' "$broken" >"$consumer/$file"
  expect_job_fails 'a syntax error' "$file" "$job" "$file"
  printf '%b' "$correct" >"$consumer/$file"
  expect_stated_fix_passes 'correct syntax' "$job" "$file"
}
assert_eq 'both shfmt jobs state the same fix' \
  "$(stated_text standards-format-shell)" "$(stated_text standards-format-shell-extensionless)"
check_formatter standards-format-shell tool.sh 'if true; then\n' 'if true; then\n  echo\nfi\n' \
  "$(stated_text standards-format-shell)"
check_formatter standards-format-go main.go 'package main\n\nfunc {\n' 'package main\n\nfunc main() {}\n' \
  "$(stated_text standards-format-go)"
check_formatter standards-format-js broken.js 'const = 1;\n' 'const one = 1;\n' \
  "$(stated_text standards-format-js)"
check_formatter standards-format-toml settings.toml 'ports = [\n' 'ports = [1]\n' \
  "$(stated_text standards-format-toml)"

jobs_with_text="$(awk '$2 == "name:" { name = $3 } $1 == "fail_text:" { print name }' "$root"/components/lefthook/{pipeline,lua,native-extras}.yaml)"
assert_contains 'the job list is read' "$jobs_with_text" 'standards-lint-shell'
while read -r job; do
  if grep -rqF --include='*.test.sh' "stated_text $job)" "$root/components"; then
    pass "a test applies the fix that $job states"
  else
    fail "a test applies the fix that $job states" \
      "components/lefthook/{pipeline,lua}.yaml: no test applies the fail_text of $job. Fix: in the test of its tool, add an invalid test case, do what \$(stated_text $job) says, and expect the job to pass. Not a fix: a test that only looks for words in the text"
  fi
done <<<"$jobs_with_text"

bash "$root/components/lefthook/staged-native-hooks.test.sh" || FAILED=$((FAILED + 1))

[[ $FAILED -eq 0 ]] || exit 1
