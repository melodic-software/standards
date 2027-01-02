#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1
config='.github/zizmor.yaml'
fixtures='components/zizmor/fixtures'

if ! command -v zizmor >/dev/null 2>&1; then
  skip_suite 'zizmor not installed'
fi
version_output="$(zizmor --version)"
require_min_version zizmor "${version_output##* }" 1.33.1

# zizmor discovers .github/zizmor.yaml (or .yml) from the Git root, so fixtures run in a
# scratch repo: https://docs.zizmor.sh/configuration/
project="$(mktemp -d)" || exit 2
trap 'rm -rf -- "$project"' EXIT
make_repo "$project"
mkdir -p "$project/.github/workflows"
cp "$config" "$project/.github/"
cp "$fixtures/good/first-party-float.yml" "$project/.github/workflows/"
cp "$fixtures/good/dependabot.yml" "$project/.github/"

flagged_triggers() { grep -A1 -F '[dangerous-triggers]' <<<"$1"; }
audit() { (cd "$project" && zizmor --offline --no-progress --color=never -- "$@" 2>&1); }

for input in . .github .github/workflows; do
  out="$(audit "$input")"
  rc=$?
  assert_exit "first-party refs, commit pins and a 7-day cooldown audit clean (input $input)" 0 "$rc"
  assert_not_contains "no unpinned-uses finding (input $input)" "$out" 'unpinned-uses'
done

sed 's/default-days: 7/default-days: 3/' "$fixtures/good/dependabot.yml" >"$project/.github/dependabot.yml"
out="$(audit .)"
rc=$?
assert_nonzero 'a 3-day cooldown fails with the config' "$rc"
assert_contains 'dependabot-cooldown flags the 3-day cooldown' "$out" 'dependabot-cooldown'
cp "$fixtures/good/dependabot.yml" "$project/.github/"

cp "$fixtures/bad/third-party-tag.yml" "$fixtures/bad/vendor-tag.yml" "$project/.github/workflows/"
out="$(audit .)"
rc=$?
assert_nonzero 'a tag of another publisher fails with the config' "$rc"
assert_contains 'the third-party tag is rejected' "$out" 'third-party-tag.yml:'
assert_not_contains 'first-party refs stay admitted' "$out" 'first-party-float.yml:'
vendor_uses="$(grep -c 'uses:' "$fixtures/bad/vendor-tag.yml")"
assert_eq 'every vendor tag is rejected' "$vendor_uses" "$(grep -c 'vendor-tag.yml:' <<<"$out")"

rm "$project/.github/workflows/third-party-tag.yml" "$project/.github/workflows/vendor-tag.yml"

mkdir -p "$project/.github/actions/own"
cat <<'EOF' >"$project/.github/actions/own/action.yml"
name: own
description: Uses a vendor tag
runs:
  using: composite
  steps:
    - uses: github/codeql-action/init@v4
EOF
out="$(audit .)"
rc=$?
assert_nonzero 'a vendor tag inside an own composite action fails with the config' "$rc"
assert_contains 'the composite action is the one that fails' "$out" 'actions/own/action.yml:'
rm -r "$project/.github/actions"

cat <<'EOF' >"$project/.github/workflows/parallel-steps.yml"
name: parallel-steps
on: push
permissions: {}
jobs:
  verify:
    runs-on: ubuntu-24.04
    steps:
      - parallel:
          - name: First check
            run: exit 0
          - name: Second check
            run: exit 0
EOF
out="$(audit .)"
rc=$?
assert_exit 'parallel steps audit clean' 0 "$rc"
rm "$project/.github/workflows/parallel-steps.yml"

callers=(
  components/pr-unblock/on-pull-request-unblock.yml
  components/pr-review/on-pull-request-review.yml
  components/red-main-recovery/on-red-main-recovery.yml
  components/work-implement/on-work-implement.yml
)
for caller in "${callers[@]}"; do cp "$caller" "$project/.github/workflows/"; done
out="$(audit .)"
rc=$?
assert_exit 'the synced workflow_run callers audit clean with no repository overlay' 0 "$rc"
cp components/pr-review/on-pull-request-review-approving-review.yml "$project/.github/workflows/on-pull-request-review.yml"
cp components/pr-review/on-review-submitted.yml "$project/.github/workflows/"
out="$(audit .)"
rc=$?
assert_exit 'the callers for approving reviews audit clean' 0 "$rc"
cp "${callers[0]}" "$project/.github/workflows/on-other-event.yml"
out="$(audit .)"
rc=$?
assert_nonzero 'the same trigger in any other workflow file still fails' "$rc"
triggers="$(flagged_triggers "$out")"
assert_contains 'dangerous-triggers flags the other file' "$triggers" 'on-other-event.yml:'
assert_not_contains 'dangerous-triggers stays ignored for the synced caller' "$triggers" 'on-pull-request-unblock.yml:'
rm "$project/.github/workflows/on-other-event.yml"

rm "$project/.github/zizmor.yaml"
out="$(audit .)"
rc=$?
assert_nonzero 'first-party refs fail without the config (removal tripwire)' "$rc"
assert_contains 'control run flags first-party refs' "$out" 'first-party-float.yml:'
triggers="$(flagged_triggers "$out")"
for caller in "${callers[@]}"; do
  assert_contains "control run flags the trigger of ${caller##*/}" "$triggers" "${caller##*/}:"
done

[[ $FAILED -eq 0 ]] || exit 1
