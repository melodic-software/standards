#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/real-tool.sh
source "$root/components/lefthook/lib/real-tool.sh"
# shellcheck source=components/lefthook/lib/stated-fix-helpers.sh
source "$root/components/lefthook/lib/stated-fix-helpers.sh"
unset CLAUDECODE AI_AGENT

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

remote="$work/info/lefthook-remotes/standards-main"
mkdir -p "$remote/components"
cp -R "$root/.lefthook" "$remote/"
cp -R "$root/components/lefthook" "$root/components/biome" "$root/components/lua" "$root/components/literal-ban-policy" "$root/components/max-file-lines" "$root/components/markdown-existence" "$root/components/go-analysis" "$root/components/preflight-providers" "$root/components/ty" "$remote/components/"
write_check_defaults "$remote"
mkdir -p "$remote/.github"
cp "$root/.github/zizmor.yaml" "$remote/.github/"
cp "$root"/{.hadolint.yaml,.markdownlint-cli2.jsonc} "$remote/"

add_tools() {
  local directory="$1" tool
  shift
  mkdir -p "$directory"
  for tool in "$@"; do
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$(real_tool::path "$tool")" >"$directory/$tool"
    chmod +x "$directory/$tool"
  done
}

basics="$work/basics"
add_tools "$basics" cat git grep head mktemp rm sed sh sort tr xargs
add_fake_tool() {
  mkdir -p "$1"
  printf '#!/bin/sh\nexit 0\n' >"$1/$2"
  chmod +x "$1/$2"
}
printf '#!/bin/sh\necho "${TEST_KERNEL:-Linux}"\n' >"$basics/uname"
chmod +x "$basics/uname"
with_ast_grep="$work/with-only-ast-grep"
add_fake_tool "$with_ast_grep" ast-grep
with_node="$work/with-real-node"
add_tools "$with_node" node
with_pwsh_only="$work/with-pwsh-but-no-analyzer"
mkdir -p "$with_pwsh_only"
printf '#!/bin/sh\nexit 3\n' >"$with_pwsh_only/pwsh"
chmod +x "$with_pwsh_only/pwsh"
with_biome="$work/with-biome"
add_fake_tool "$with_biome" biome
with_editorconfig_checker="$work/with-only-editorconfig-checker"
add_fake_tool "$with_editorconfig_checker" editorconfig-checker
with_stylua="$work/with-stylua"
add_fake_tool "$with_stylua" stylua
with_go="$work/with-only-go"
add_fake_tool "$with_go" go
with_golangci_lint="$work/with-only-golangci-lint"
add_fake_tool "$with_golangci_lint" golangci-lint
with_ty="$work/with-only-ty"
add_fake_tool "$with_ty" ty
with_complexipy="$work/with-only-complexipy"
add_fake_tool "$with_complexipy" complexipy
with_yamllint="$work/with-only-yamllint"
add_fake_tool "$with_yamllint" yamllint
with_hadolint="$work/with-only-hadolint"
add_fake_tool "$with_hadolint" hadolint
with_tombi="$work/with-only-tombi"
add_fake_tool "$with_tombi" tombi
with_gdtoolkit="$work/with-only-gdtoolkit"
add_fake_tool "$with_gdtoolkit" gdformat
add_fake_tool "$with_gdtoolkit" gdlint
with_sqruff="$work/with-only-sqruff"
add_fake_tool "$with_sqruff" sqruff
with_jq="$work/with-only-jq"
add_fake_tool "$with_jq" jq
with_lychee="$work/with-only-lychee"
add_fake_tool "$with_lychee" lychee
cp "$root/lychee.toml" "$remote/"

plain="$work/plain"
enforced="$work/enforced"
make_repo "$plain"
make_repo "$enforced"
printf '{}\n' >"$plain/biome.json"
printf '{ "files": { "includes": ["**"] } }\n' >"$enforced/biome.json"
printf '{ "checks": {} }\n' >"$enforced/automation.json"
for name in ci.yml main.go app.js notes.md app.py run.ps1 run.sh app.lua app.toml app.gd app.sql Dockerfile filter.jq app.service; do
  printf 'text\n' | tee "$plain/$name" >"$enforced/$name"
done
git -C "$plain" add run.ps1
mkdir -p "$plain/.github"
printf '{ "schemaVersion": 1, "allow": [] }\n' >"$plain/.github/markdown-existence.json"

run_hook() {
  local event="$1" script="$2" repo="$3" path="$4"
  shift 4
  out="$(cd "$repo" && env "$@" PATH="$path" /bin/sh "$remote/.lefthook/$event/standards-$script.sh" "${files[@]}" 2>&1)"
  rc=$?
}

skip_tool() {
  skip_setting=(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing "GIT_CONFIG_VALUE_0=other, $1")
}

check_missing() {
  local script="$1" tool="$2" file="$3" repo="${4:-$plain}" path="${5:-$basics}" check="${6:-this check}"
  local label="standards-$script without $tool"
  local -a files=("$file") skip_setting
  covered+=" $script "

  run_hook pre-commit "$script" "$repo" "$path" CLAUDECODE=1
  assert_exit "$label fails an agent" 1 "$rc"
  assert_contains "$label tells an agent what to install" "$out" "FAIL: $tool missing. Install: "
  assert_contains "$label tells an agent what did not run" "$out" "Not run: $check. Not a fix: bypassing the hook."
  assert_contains "standards-$script says to install a missing tool" "$(stated_text "standards-$script")" 'install the missing tool'
  assert_contains "$label gives an agent the skip setting" "$out" "git -c checks.skipmissing=$tool commit"
  run_hook pre-commit "$script" "$repo" "$path" AI_AGENT=other
  assert_exit "$label fails any other agent" 1 "$rc"

  run_hook pre-commit "$script" "$repo" "$path"
  assert_exit "$label passes for a person" 0 "$rc"
  assert_contains "$label tells a person that it did not run" "$out" "NOTICE: $tool missing, so $check did not run. Install: "
  assert_eq "$label tells a person in one line" 1 "$(grep -c . <<<"$out")"

  skip_tool "$tool"
  run_hook pre-commit "$script" "$repo" "$path" "${skip_setting[@]}" CLAUDECODE=1
  assert_exit "$label honors checks.skipmissing" 0 "$rc"
  assert_eq "$label says that it was skipped" "SKIPPED: $tool (missing)" "$out"
  skip_tool "$tool-other"
  run_hook pre-commit "$script" "$repo" "$path" "${skip_setting[@]}" CLAUDECODE=1
  assert_exit "$label matches whole names in checks.skipmissing" 1 "$rc"
}

check_stated_install() {
  local script="$1" tool="$2" file="$3" path="${4:-$basics}"
  local -a files=("$file")
  add_fake_tool "$work/with-$tool" "$tool"
  run_hook pre-commit "$script" "$plain" "$path:$work/with-$tool" CLAUDECODE=1
  assert_exit "standards-$script passes an agent once $tool is installed" 0 "$rc"
}

covered=' '
check_missing actionlint actionlint ci.yml
check_missing ast-grep ast-grep app.js
check_missing ast-grep node app.js "$plain" "$basics:$with_ast_grep"
check_missing editorconfig editorconfig-checker notes.md
check_missing editorconfig node notes.md "$enforced" "$basics:$with_editorconfig_checker"
check_missing format-go gofmt main.go
check_missing format-js biome app.js
check_missing format-js node app.js "$enforced"
check_missing format-markdown markdownlint-cli2 notes.md
check_missing format-python ruff app.py
check_missing format-shell shfmt run.sh
check_missing format-gdscript gdformat app.gd
check_missing format-gdscript node app.gd "$plain" "$basics:$with_gdtoolkit"
check_missing format-toml tombi app.toml
check_missing format-toml node app.toml "$plain" "$basics:$with_tombi"
check_missing lint-gdscript gdlint app.gd
check_missing lint-gdscript node app.gd "$plain" "$basics:$with_gdtoolkit"
check_missing lint-js biome app.js
check_missing lint-js node app.js "$enforced"
check_missing lint-js node app.js "$enforced" "$basics:$with_biome"
check_missing lint-python ruff app.py
check_missing lint-shell shellcheck run.sh
check_missing lint-sql sqruff app.sql
check_missing lint-sql node app.sql "$plain" "$basics:$with_sqruff"
check_missing go golangci-lint main.go
check_missing go go main.go "$plain" "$basics:$with_golangci_lint"
check_missing go node main.go "$plain" "$basics:$with_golangci_lint:$with_go"
check_missing lint-toml tombi app.toml
check_missing lint-toml node app.toml "$plain" "$basics:$with_tombi"
check_missing lua stylua app.lua
check_missing complexipy complexipy app.py
check_missing complexipy node app.py "$plain" "$basics:$with_complexipy"
check_missing ty ty app.py
check_missing ty node app.py "$plain" "$basics:$with_ty"
check_missing lua selene app.lua "$plain" "$basics:$with_stylua"
check_missing max-file-lines node notes.md
check_missing markdown-existence node notes.md
check_missing policy-ratchets node notes.md "$enforced"
check_missing psscriptanalyzer node run.ps1
check_missing psscriptanalyzer pwsh run.ps1 "$plain" "$basics:$with_node"
check_missing psscriptanalyzer PSScriptAnalyzer run.ps1 "$plain" "$basics:$with_node:$with_pwsh_only"
check_missing typos typos notes.md
check_missing yamllint yamllint ci.yml
check_missing yamllint node ci.yml "$plain" "$basics:$with_yamllint"
check_missing zizmor zizmor ci.yml "$plain" "$basics" 'the GitHub Actions security scan'
check_missing hadolint hadolint Dockerfile "$plain" "$basics" 'the Dockerfile lint'
check_missing hadolint node Dockerfile "$plain" "$basics:$with_hadolint"
check_missing lint-jq jq filter.jq "$plain" "$basics" 'the jq syntax check'
check_missing lint-jq node filter.jq "$plain" "$basics:$with_jq"
check_missing lint-awk gawk sum.awk "$plain" "$basics" 'the Awk syntax check'
check_missing lint-systemd systemd-analyze app.service "$plain" "$basics" 'the systemd unit check'
check_missing lychee-offline lychee notes.md "$plain" "$basics" 'the offline link check'
check_missing lychee-offline node notes.md "$enforced" "$basics:$with_lychee" 'the offline link check'
check_missing literal-ban node ci.yml "$plain" "$basics" 'the literal-ban policy check'

check_stated_install actionlint actionlint ci.yml
check_stated_install ast-grep node app.js "$basics:$with_ast_grep"
check_stated_install editorconfig editorconfig-checker notes.md
check_stated_install format-go gofmt main.go
check_stated_install format-js biome app.js
check_stated_install format-markdown markdownlint-cli2 notes.md
check_stated_install format-python ruff app.py
check_stated_install format-shell shfmt run.sh
check_stated_install lint-js biome app.js
check_stated_install lint-python ruff app.py
check_stated_install lint-shell shellcheck run.sh
check_stated_install max-file-lines node notes.md
check_stated_install markdown-existence node notes.md
check_stated_install typos typos notes.md
check_stated_install yamllint node ci.yml "$basics:$with_yamllint"
check_stated_install zizmor zizmor ci.yml
check_stated_install hadolint hadolint Dockerfile "$basics:$with_node"
check_stated_install format-gdscript gdformat app.gd "$basics:$with_node"
check_stated_install format-toml tombi app.toml "$basics:$with_node"
check_stated_install lint-gdscript gdlint app.gd "$basics:$with_node"
check_stated_install lint-sql sqruff app.sql "$basics:$with_node"
check_stated_install go golangci-lint main.go "$basics:$with_node:$with_go"
check_stated_install complexipy complexipy app.py "$basics:$with_node"
check_stated_install ty ty app.py "$basics:$with_node"
check_stated_install lint-toml tombi app.toml "$basics:$with_node"
check_stated_install lint-jq jq filter.jq "$basics:$with_node"
check_stated_install lint-awk gawk sum.awk
check_stated_install lint-systemd systemd-analyze app.service
check_stated_install lychee-offline lychee notes.md
check_stated_install literal-ban node ci.yml

check_systemd_elsewhere() {
  local -a files=(app.service)
  run_hook pre-commit lint-systemd "$plain" "$basics" CLAUDECODE=1 TEST_KERNEL=Darwin
  assert_exit 'standards-lint-systemd passes where the system is not Linux' 0 "$rc"
  assert_contains 'standards-lint-systemd says that it is skipped there' "$out" 'standards-lint-systemd: skipped'
}
check_systemd_elsewhere

check_missing_gitleaks() {
  local label="$1"
  shift
  local -a files=()
  run_hook pre-commit gitleaks "$plain" "$basics" "$@"
  assert_exit "standards-gitleaks without gitleaks fails $label" 1 "$rc"
  assert_contains "standards-gitleaks names gitleaks for $label" "$out" 'gitleaks is not on PATH. Install it: '
  assert_contains "standards-gitleaks says to $label what is not a fix" "$out" 'Not a fix: skipping the secret scan.'
  assert_not_contains "standards-gitleaks reports no secret to $label" "$out" 'possible secret'
}
skip_tool gitleaks
check_missing_gitleaks 'a person'
check_missing_gitleaks 'an agent' CLAUDECODE=1
check_missing_gitleaks 'a person who sets checks.skipmissing' "${skip_setting[@]}"
check_missing_gitleaks 'an agent that sets checks.skipmissing' "${skip_setting[@]}" CLAUDECODE=1

check_content_scan_without_bash() {
  local event="$1" script="$1-content"
  local -a files=()
  skip_tool bash
  run_hook "$event" "$script" "$plain" "$basics" "${skip_setting[@]}" CLAUDECODE=1
  assert_exit "standards-$script without bash ignores checks.skipmissing" 1 "$rc"
  assert_contains "standards-$script names bash" "$out" 'FAIL: bash missing. Install: '
  assert_not_contains "standards-$script offers no skip" "$out" 'checks.skipmissing'
}
if [[ "$(readlink -f /bin/sh)" == *bash* ]]; then
  skip_case '/bin/sh is bash, so bash cannot be missing'
else
  check_content_scan_without_bash pre-commit
  check_content_scan_without_bash pre-push
fi

tested_elsewhere=' comment-lint exec-bit gitleaks pre-commit-content pre-commit-refused-text pre-commit-worktree-guard yaml-parse '
for script in "$root"/.lefthook/pre-commit/standards-*.sh; do
  name="${script##*/standards-}"
  assert_contains "the missing-tool cases cover ${script##*/}" "$covered$tested_elsewhere" " ${name%.sh} "
done

[[ $FAILED -eq 0 ]] || exit 1
