# shellcheck shell=bash

: "${root:?set root to the repository root before sourcing this file}"
# shellcheck source=components/lefthook/lib/check-defaults-fixture.sh
source "$root/components/lefthook/lib/check-defaults-fixture.sh"

new_hook_consumer() {
  local directory="$1" component
  remote="$directory/info/lefthook-remotes/standards-main"
  consumer="$directory/consumer"
  mkdir -p "$remote/components" "$remote/.github"
  cp -R "$root/.lefthook" "$remote/"
  for component in ast-grep bidi-unicode biome lefthook literal-ban-policy lua markdown-existence max-file-lines no-magic-ids policy-ratchets psscriptanalyzer trusted-actors; do
    cp -R "$root/components/$component" "$remote/components/"
  done
  write_check_defaults "$remote"
  cp "$root"/{.editorconfig-checker.json,.markdownlint-cli2.jsonc,.shellcheckrc,.yamllint.yaml,_typos.toml,lychee.toml,package.json,ruff.toml} "$remote/"
  cp "$root/.github/actionlint.yaml" "$remote/.github/"
  make_repo "$consumer"
  cp "$root/.editorconfig" "$consumer/"
  printf '{ "checks": {} }\n' >"$consumer/automation.json"
  git -C "$consumer" add -A
}

stated_text() {
  awk -v job="$1" '
    $1 == "-" && $2 == "name:" { name = $3 }
    name == job && sub(/^ *fail_text: "/, "") { sub(/"$/, ""); print; exit }
  ' "$root"/components/lefthook/{pipeline,lua,native-extras,pre-push-extras}.yaml
}

run_job() {
  local job="$1"
  shift
  git -C "$consumer" add -A
  local -a agent_env=()
  if [[ -n "${AI_AGENT:-}" ]]; then
    agent_env=(AI_AGENT="$AI_AGENT")
  elif [[ "${CLAUDECODE:-}" == 1 ]]; then
    agent_env=(CLAUDECODE=1)
  else
    agent_env=(AI_AGENT=1)
  fi
  out="$(cd "$consumer" && env -u GITHUB_ACTIONS "${agent_env[@]}" sh "$remote/.lefthook/pre-commit/${job%-extensionless}.sh" "$@" 2>&1)"
  rc=$?
}

expect_job_fails() {
  local label="$1" needle="$2"
  shift 2
  run_job "$@"
  assert_nonzero "$1 fails on $label" "$rc"
  assert_contains "$1 locates $label" "$out" "$needle"
}

expect_stated_fix_passes() {
  local label="$1"
  shift
  run_job "$@"
  assert_eq "$1 passes after its stated fix: $label" 'exit 0' "exit $rc$([[ $rc -eq 0 ]] || printf '%s' "$out")"
}

insert_line() {
  local file="$1" number="$2" text="$3"
  { head -n "$((number - 1))" "$file" && printf '%s\n' "$text" && tail -n "+$number" "$file"; } >"$file.new"
  mv "$file.new" "$file"
}
