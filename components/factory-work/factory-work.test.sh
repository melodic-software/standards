#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

command -v yq >/dev/null 2>&1 || skip_suite 'Mike Farah yq v4 is not installed'
[[ "$(yq --version 2>/dev/null)" =~ version[[:space:]]+v?4\. ]] ||
  skip_suite 'Mike Farah yq v4 is required'

component='factory-work-caller'
source_file='components/factory-work/factory-work.yml'
destination='.github/workflows/factory-work.yml'
manifest='distribution/sync-manifest.yml'
actionlint_config='.github/actionlint.yaml'
gate_ref='melodic-software/ci-workflows/.github/workflows/_factory-gate.yml@main'
work_ref='melodic-software/ci-workflows/.github/workflows/factory-work.yml@main'

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

q() { yq -r "$1" "$source_file"; }

assert_file_exists 'the caller component exists' "$source_file"
header="$(head -n 10 "$source_file")"
assert_contains 'header marks the file sync-managed' "$header" 'SYNC-MANAGED FILE'
assert_contains 'header names the standards source path' "$header" "$source_file"
assert_contains 'header names the manifest component' "$header" "$component"

assert_eq 'workflow name is Factory Work' 'Factory Work' "$(q '.name')"
assert_eq 'triggers on issues, workflow_run, workflow_dispatch' \
  'issues,workflow_dispatch,workflow_run' "$(q '.on | keys | sort | join(",")')"
assert_eq 'workflow permissions is deny-all' '{}' "$(q '.permissions')"
assert_eq 'concurrency does not cancel in-progress work' 'false' "$(q '.concurrency["cancel-in-progress"]')"
assert_eq 'jobs are verify-trigger and factory-work' 'factory-work,verify-trigger' "$(q '.jobs | keys | sort | join(",")')"

gate_job='.jobs["verify-trigger"]'
assert_eq 'verify-trigger calls _factory-gate.yml@main' "$gate_ref" "$(q "$gate_job.uses")"
assert_eq 'verify-trigger passes ubuntu-24.04 runner' 'ubuntu-24.04' "$(q "$gate_job.with.runner")"
assert_eq 'verify-trigger permissions are read-only actions/contents/issues' \
  'actions=read,contents=read,issues=read' \
  "$(q "$gate_job"'.permissions | to_entries | sort_by(.key) | map(.key + "=" + .value) | join(",")')"
assert_eq 'verify-trigger sets cache-mode: none' 'none' "$(q "$gate_job"'["cache-mode"]')"
assert_eq 'verify-trigger forwards no secrets' 'null' "$(q "$gate_job.secrets")"

work_job='.jobs["factory-work"]'
assert_eq 'factory-work needs verify-trigger' 'verify-trigger' "$(q "$work_job.needs | join(\",\")")"
assert_eq 'factory-work calls factory-work.yml@main' "$work_ref" "$(q "$work_job.uses")"
assert_eq 'factory-work passes ubuntu-24.04 runner' 'ubuntu-24.04' "$(q "$work_job.with.runner")"
assert_eq 'factory-work sets cache-mode: none' 'none' "$(q "$work_job"'["cache-mode"]')"
assert_eq 'factory-work passes OAuth-only secrets (zero API keys)' \
  'CLAUDE_CODE_OAUTH_TOKEN,FALLBACK_CLAUDE_CODE_OAUTH_TOKEN' \
  "$(q "$work_job.secrets | keys | sort | join(\",\")")"
assert_eq 'factory-work permissions match policy' \
  'actions=read,contents=write,id-token=write,issues=write,pull-requests=write' \
  "$(q "$work_job"'.permissions | to_entries | sort_by(.key) | map(.key + "=" + .value) | join(",")')"

assert_eq "manifest maps $component to $destination" "$destination" \
  "$(yq -r ".components.\"$component\".files.\"$source_file\"" "$manifest")"
assert_eq "$component ships one file" '1' "$(yq -r ".components.\"$component\".files | length" "$manifest")"
assert_eq "$component has no requires edges" '0' "$(yq -r ".components.\"$component\".requires // [] | length" "$manifest")"

assert_eq 'ci-workflows keeps factory-work-caller locally-owned (hosts reusable)' 'true' \
  "$(yq -r '.targets["melodic-software/ci-workflows"]["locally-owned"] | contains(["factory-work-caller"])' "$manifest")"
assert_eq 'claude-code-plugins keeps factory-work-caller locally-owned' 'true' \
  "$(yq -r '.targets["melodic-software/claude-code-plugins"]["locally-owned"] | contains(["factory-work-caller"])' "$manifest")"

for private_target in \
  melodic-software/azure-iac \
  melodic-software/claude-code-proxy \
  melodic-software/dotfiles \
  melodic-software/github-iac \
  melodic-software/knowledge-corpus \
  melodic-software/medley \
  melodic-software/provisioning \
  melodic-software/songwriting; do
  assert_eq "$private_target never manages hosted-runner factory-work-caller" 'false' \
    "$(yq -r ".targets[\"$private_target\"].managed | contains([\"$component\"])" "$manifest")"
done

synthetic_root="$scratch/standards-src"
git clone -q "$root" "$synthetic_root"
mkdir -p "$synthetic_root/components/factory-work"
cp "$source_file" "$synthetic_root/$source_file"
cp "$manifest" "$synthetic_root/$manifest"
yq -i '.targets["melodic-software/.github"].managed += ["factory-work-caller"] | .targets["melodic-software/.github"].managed |= sort' "$synthetic_root/$manifest"
git -C "$synthetic_root" add "$source_file" "$manifest"
git -C "$synthetic_root" -c commit.gpgsign=false -c user.name='test' -c user.email='test@example.com' commit -qm 'opt-in test' --no-verify

consumer="$scratch/consumer"
make_repo "$consumer"
git -C "$consumer" remote add origin "https://github.com/melodic-software/.github.git"
bash "$root/distribution/sync-manifest.sh" apply \
  --source-root "$synthetic_root" \
  --manifest "$manifest" \
  --target melodic-software/.github \
  --target-root "$consumer" >/dev/null
assert_exit 'opt-in public target materializes cleanly' 0 "$?"
assert_file_exists 'opt-in public target receives factory-work.yml' "$consumer/$destination"
if cmp -s "$source_file" "$consumer/$destination"; then
  pass 'opt-in target receives component bytes unchanged'
else
  fail 'opt-in target receives component bytes unchanged' 'byte mismatch'
fi
if command -v actionlint >/dev/null 2>&1; then
  mkdir -p "$consumer/.github"
  cp "$actionlint_config" "$consumer/$actionlint_config"
  out="$(cd "$consumer" && actionlint -no-color 2>&1)"
  assert_exit 'materialized caller lints clean with actionlint' 0 "$?"
  assert_silent 'actionlint emits zero findings' "$out"
else
  skip_case 'actionlint not installed'
fi

[[ $FAILED -eq 0 ]] || exit 1
