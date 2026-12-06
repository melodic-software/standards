#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TEST_TMPDIR"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

source_file="$root/components/commit-convention/commit-convention.yml"
well_known="docs/conventions/source-control/commit-convention.yml"
plugins="$TEST_TMPDIR/claude-code-plugins"
if git clone -q --depth 1 --filter=blob:none --sparse https://github.com/melodic-software/claude-code-plugins "$plugins" &&
  git -C "$plugins" sparse-checkout set plugins/guardrails; then
  pass 'fetched the guardrails plugin at claude-code-plugins main'
else
  fail 'fetched the guardrails plugin at claude-code-plugins main' 'fetch-error: git clone failed'
  exit 1
fi
resolver="$plugins/plugins/guardrails/hooks/resolve-convention-pattern.sh"
hook="$plugins/plugins/guardrails/git-hooks/commit-msg-convention.sh"
policy="$root/components/pr-convention-policy/policy.json"
yaml_package="$root/components/pr-convention-policy/package.json"

node_eval() {
  node -e "const yaml = require('module').createRequire(process.argv[1])('yaml');
const fs = require('fs');
$1" "$yaml_package" "${@:2}"
}

sorted_csv() { tr ',' '\n' | sed '/^$/d' | LC_ALL=C sort | paste -sd, -; }

parsed="$(node_eval 'const d = yaml.parse(fs.readFileSync(process.argv[2], "utf8"));
process.stdout.write(JSON.stringify([d.dialect, d.subject_pattern, d.pr_title_pattern]));' "$source_file")"
rc=$?
assert_exit 'the convention file parses as YAML' 0 "$rc"
dialect="$(node -e 'process.stdout.write(JSON.parse(process.argv[1])[0] ?? "")' "$parsed")"
pattern="$(node -e 'process.stdout.write(JSON.parse(process.argv[1])[1] ?? "")' "$parsed")"
pr_title="$(node -e 'process.stdout.write(JSON.parse(process.argv[1])[2] ?? "")' "$parsed")"
assert_eq 'dialect is posix-ere' 'posix-ere' "$dialect"
# shellcheck disable=SC2016  # the backticks are literal: the resolver's deferral marker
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
policy_types="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).title.allowedTypes.join(","))' "$policy" | sorted_csv)"
assert_eq 'types equal pr-convention-policy title.allowedTypes' "$policy_types" "$file_types"

require_scope="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).title.requireScope))' "$policy")"
assert_eq 'pr-convention-policy keeps the scope optional, as the pattern does' 'false' "$require_scope"

extract_direct_contract_pin() {
  sed -E -n 's#^ *(-[[:space:]]+)?uses:[[:space:]]*melodic-software/ci-workflows/\.github/actions/pr-require-checks/(check-contract|report-ci-status)@([0-9a-f]{40}|main)([[:space:]].*)?$#\3#p' \
    "$1" | sort -u
}

extract_factory_checks_pin() {
  sed -E -n 's#^ *uses:[[:space:]]*melodic-software/ci-workflows/\.github/workflows/factory-checks\.yml@([0-9a-f]{40}|main)([[:space:]].*)?$#\1#p' \
    "$1" | sort -u
}

sample_sha='0123456789abcdef0123456789abcdef01234567'
for legacy_case in \
  "check-contract|$sample_sha" \
  "check-contract|main" \
  "report-ci-status|$sample_sha" \
  "report-ci-status|main"; do
  action="${legacy_case%|*}"
  ref="${legacy_case#*|}"
  wf="$TEST_TMPDIR/legacy-${action}-${ref}.yml"
  printf 'jobs:\n  ci-status:\n    steps:\n      - uses: melodic-software/ci-workflows/.github/actions/pr-require-checks/%s@%s\n' \
    "$action" "$ref" >"$wf"
  assert_eq "legacy caller ${action}@${ref} extracts direct pin" "$ref" "$(extract_direct_contract_pin "$wf")"
  assert_eq "legacy caller ${action}@${ref} does not match factory-checks" '' "$(extract_factory_checks_pin "$wf")"
done

for ref in "$sample_sha" main; do
  wf="$TEST_TMPDIR/factory-checks-${ref}.yml"
  printf 'jobs:\n  pr-run-checks:\n    uses: melodic-software/ci-workflows/.github/workflows/factory-checks.yml@%s\n' \
    "$ref" >"$wf"
  assert_eq "factory-checks.yml@${ref} leaves direct pin empty" '' "$(extract_direct_contract_pin "$wf")"
  assert_eq "factory-checks.yml@${ref} extracts facade pin" "$ref" "$(extract_factory_checks_pin "$wf")"
done

for other_facade in factory-intake.yml factory-dossier.yml factory-work.yml factory-pr-pipeline.yml factory-sweep.yml; do
  wf="$TEST_TMPDIR/${other_facade}"
  printf 'jobs:\n  run:\n    uses: melodic-software/ci-workflows/.github/workflows/%s@main\n' \
    "$other_facade" >"$wf"
  assert_eq "${other_facade} does not match direct contract pin" '' "$(extract_direct_contract_pin "$wf")"
  assert_eq "${other_facade} does not match factory-checks pin" '' "$(extract_factory_checks_pin "$wf")"
done

auth=()
token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
[[ -n "$token" ]] && auth=(-H "Authorization: Bearer $token")
contract_pin="$(extract_direct_contract_pin "$root/.github/workflows/pr-require-checks.yml")"
if [[ -z "$contract_pin" ]]; then
  facade_pin="$(extract_factory_checks_pin "$root/.github/workflows/pr-require-checks.yml")"
  if [[ "$facade_pin" =~ ^([0-9a-f]{40}|main)$ ]]; then
    facade_yml="$TEST_TMPDIR/factory-checks.yml"
    if curl -fsSL "${auth[@]+"${auth[@]}"}" -H 'Accept: application/vnd.github.raw' \
      "https://api.github.com/repos/melodic-software/ci-workflows/contents/.github/workflows/factory-checks.yml?ref=$facade_pin" \
      -o "$facade_yml"; then
      if grep -qE '^[^#]*uses:[[:space:]]*[.$]/\.github/actions/pr-require-checks/(check-contract|report-ci-status)([[:space:]]|$)' "$facade_yml"; then
        contract_pin="$facade_pin"
      else
        contract_pin="$(extract_direct_contract_pin "$facade_yml")"
      fi
    fi
  fi
fi
if [[ "$contract_pin" =~ ^([0-9a-f]{40}|main)$ ]]; then
  pass 'pr-require-checks.yml resolves to one check-contract or report-ci-status ref (main or a full SHA)'
else
  fail 'pr-require-checks.yml resolves to one check-contract or report-ci-status ref (main or a full SHA)' "got: $contract_pin"
fi
action_yml="$TEST_TMPDIR/check-contract-action.yml"
if curl -fsSL "${auth[@]+"${auth[@]}"}" -H 'Accept: application/vnd.github.raw' \
  "https://api.github.com/repos/melodic-software/ci-workflows/contents/.github/actions/pr-require-checks/check-contract/action.yml?ref=$contract_pin" \
  -o "$action_yml"; then
  pass "fetched check-contract action.yml at ${contract_pin:0:7}"
  action_types="$(node_eval 'const d = yaml.parse(fs.readFileSync(process.argv[2], "utf8"));
process.stdout.write(String(d?.inputs?.types?.default ?? ""));' "$action_yml" | sorted_csv)"
  assert_eq "types equal the check-contract types default at ${contract_pin:0:7}" "$action_types" "$file_types"
else
  fail "fetched check-contract action.yml at ${contract_pin:0:7}" 'fetch-error: the contents API read failed'
fi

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
