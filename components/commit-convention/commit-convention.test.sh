#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

source_file="$root/components/commit-convention/commit-convention.yml"
well_known="docs/conventions/source-control/commit-convention.yml"
plugins="$TEST_TMPDIR/claude-code-plugins"
if git clone -q --depth 1 --filter=blob:none --sparse "${CLAUDE_CODE_PLUGINS_REPO:-https://github.com/melodic-software/claude-code-plugins}" "$plugins" &&
  git -C "$plugins" sparse-checkout set plugins/guardrails lib docs/contracts scripts/plugin-bundles scripts/plugin-bundles.d; then
  pass 'fetched the guardrails plugin at claude-code-plugins main'
else
  fail 'fetched the guardrails plugin at claude-code-plugins main' 'fetch-error: git clone failed'
  exit 1
fi
guardrails_root="$plugins/plugins/guardrails"
if [[ ! -f "$guardrails_root/hooks/resolve-convention-pattern.sh" ]]; then
  if bash "$plugins/scripts/assemble-plugins.sh" --plugin guardrails >/dev/null; then
    guardrails_root="$plugins/.dist/plugins/guardrails"
    pass 'assembled the guardrails plugin from bundle manifests'
  else
    fail 'assembled the guardrails plugin from bundle manifests' 'assemble-plugins.sh --plugin guardrails failed'
    exit 1
  fi
fi
resolver="$guardrails_root/hooks/resolve-convention-pattern.sh"
hook="$guardrails_root/git-hooks/commit-msg-convention.sh"
policy="$root/components/pr-convention-policy/policy.json"
yaml_package="$root/components/pr-convention-policy/package.json"

node_eval() {
  node -e "const yaml = require('module').createRequire(process.argv[1])('yaml');
const fs = require('fs');
$1" "$yaml_package" "${@:2}"
}

sorted_csv() { tr ',' '\n' | sed '/^$/d' | LC_ALL=C sort | paste -sd, -; }

parsed="$(node_eval 'const d = yaml.parse(fs.readFileSync(process.argv[2], "utf8"));
for (const value of [d.dialect, d.subject_pattern, d.pr_title_pattern]) console.log(value ?? "");' "$source_file")"
rc=$?
assert_exit 'the convention file parses as YAML' 0 "$rc"
{
  IFS= read -r dialect
  IFS= read -r pattern
  IFS= read -r pr_title
} <<<"$parsed"
assert_eq 'dialect is posix-ere' 'posix-ere' "$dialect"
assert_eq 'pr_title_pattern defers to subject_pattern' 'Same as `subject_pattern`.' "$pr_title"
if [[ "$pattern" == *"'"* ]]; then
  fail 'subject_pattern holds no single quote' 'the resolver strips one quote pair and does no escape processing'
else
  pass 'subject_pattern holds no single quote'
fi

cmp -s "$source_file" "$root/$well_known"
rc=$?
assert_exit "this repository's $well_known is byte-identical to the component" 0 "$rc"
git -C "$root" ls-files --error-unmatch -- "$well_known" >/dev/null 2>&1
rc=$?
assert_exit "this repository tracks $well_known" 0 "$rc"

file_types="$(sed -E -n 's/^\^\(\(([a-z|]+)\).*/\1/p' <<<"$pattern" | tr '|' ',' | sorted_csv)"
if [[ -n "$file_types" ]]; then
  pass 'the type alternation is extractable from subject_pattern'
else
  fail 'the type alternation is extractable from subject_pattern' "pattern: $pattern"
fi
{
  IFS= read -r policy_types
  IFS= read -r require_scope
} < <(node -e 'const { title } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
console.log(title.allowedTypes.join(","));
console.log(String(title.requireScope));' "$policy")
policy_types="$(sorted_csv <<<"$policy_types")"
assert_eq 'types equal pr-convention-policy title.allowedTypes' "$policy_types" "$file_types"
assert_eq 'pr-convention-policy keeps the scope optional, as the pattern does' 'false' "$require_scope"

repo="$TEST_TMPDIR/consumer"
make_repo "$repo"
mkdir -p "$repo/${well_known%/*}"
cp "$source_file" "$repo/$well_known"

out="$(bash "$resolver" "$repo" subject_pattern 2>/dev/null)"
rc=$?
assert_exit 'resolver ignores the file while it is untracked' 1 "$rc"

git -C "$repo" add -- "$well_known"
out="$(bash "$resolver" "$repo" subject_pattern 2>"$TEST_TMPDIR/resolver.err")"
rc=$?
assert_exit 'resolver resolves subject_pattern from the tracked file' 0 "$rc"
assert_eq 'resolver prints the pattern the YAML parser reads' "$pattern" "$out"
assert_silent 'resolver writes no diagnostic' "$(cat "$TEST_TMPDIR/resolver.err")"
out="$(bash "$resolver" "$repo" pr_title_pattern 2>/dev/null)"
rc=$?
assert_exit 'resolver resolves pr_title_pattern through the deferral' 0 "$rc"
assert_eq 'pr_title_pattern resolves to subject_pattern' "$pattern" "$out"

out="$(bash "$resolver" "$root" subject_pattern 2>/dev/null)"
rc=$?
assert_exit 'resolver resolves subject_pattern in this repository' 0 "$rc"
assert_eq "this repository's resolved pattern is the component's" "$pattern" "$out"

check_subject() {
  local subject="$1" msg="$TEST_TMPDIR/msg"
  printf '%s\n' "$subject" >"$msg"
  (cd "$repo" && GIT_EDITOR=: bash "$hook" "$msg" >/dev/null 2>&1)
}
for subject in 'feat(x): y' 'security: z' "Merge branch 'main' into x" 'Revert "feat: y"' 'fix!: drop flag'; do
  check_subject "$subject"
  assert_exit "commit-msg hook accepts: $subject" 0 "$?"
done
for subject in 'update stuff' 'feat:nospace' 'feature: y' 'Feat: y' 'Initial commit'; do
  check_subject "$subject"
  assert_exit "commit-msg hook rejects: $subject" 1 "$?"
done

[[ $FAILED -eq 0 ]] || exit 1
