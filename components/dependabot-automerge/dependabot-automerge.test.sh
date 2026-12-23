#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

command -v yq >/dev/null 2>&1 || skip_suite 'Mike Farah yq v4 is not installed'
[[ "$(yq --version 2>/dev/null)" =~ version[[:space:]]+v?4\. ]] ||
  skip_suite 'Mike Farah yq v4 is required'

component='dependabot-automerge-caller'
source='components/dependabot-automerge/dependabot-automerge.yml'
destination='.github/workflows/pr-automerge-dependabot.yml'
previous_destination='.github/workflows/pr-automerge-dependabot-hosted.yml'
manifest='distribution/sync-manifest.yml'
actionlint_config='.github/actionlint.yaml'
reusable_ref='melodic-software/ci-workflows/.github/workflows/pr-automerge-dependabot.yml@main'
canonical_group='${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}'

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

title_case() {
  local words word title=''
  IFS=- read -r -a words <<<"$1"
  for word in "${words[@]}"; do
    case "$word" in
      pr | ci | api | wip) word="${word^^}" ;;
      *) word="${word^}" ;;
    esac
    title+="${title:+ }$word"
  done
  printf '%s' "$title"
}

job='.jobs["pr-automerge-dependabot"]'
q() { yq -r "$1" "$source"; }

assert_file_exists "the caller component exists" "$source"
header="$(head -n 12 "$source")"
assert_contains "header marks the file sync-managed" "$header" 'SYNC-MANAGED FILE'
assert_contains "header names the standards source path" "$header" "$source"
assert_contains "header names the manifest component" "$header" "$component"

stem="${destination##*/}"
assert_eq "workflow name is the destination stem in Title Case" "$(title_case "${stem%.yml}")" "$(q '.name')"
assert_eq "triggers on pull_request only" 'pull_request' "$(q '.on | keys | join(",")')"
assert_eq "workflow permissions is deny-all" '{}' "$(q '.permissions')"

assert_eq "concurrency group is the canonical concurrency-policy expression" \
  "$canonical_group" "$(q '.concurrency.group')"
assert_eq "concurrency cancels in-progress runs" 'true' "$(q '.concurrency["cancel-in-progress"]')"
assert_eq "concurrency block carries exactly the two canonical keys" 'cancel-in-progress,group' \
  "$(q '.concurrency | keys | sort | join(",")')"

assert_eq "exactly one job" '1' "$(q '.jobs | length')"
assert_eq "the job is named pr-automerge-dependabot" 'pr-automerge-dependabot' "$(q '.jobs | keys | .[0]')"
assert_eq "the job display name is PR Automerge Dependabot" \
  'PR Automerge Dependabot' "$(q "$job.name")"
assert_eq "the job guards on dependabot[bot]" \
  "github.event.pull_request.user.login == 'dependabot[bot]'" "$(q "$job.if")"
assert_eq "job permissions are contents: write, issues: read, and pull-requests: write only" \
  'contents=write,issues=read,pull-requests=write' \
  "$(q "$job"'.permissions | to_entries | sort_by(.key) | map(.key + "=" + .value) | join(",")')"
assert_eq "the job calls the ci-workflows reusable at @main" \
  "$reusable_ref" "$(q "$job.uses")"
assert_eq "the job passes no inputs" 'null' "$(q "$job.with")"
assert_eq "the job opens no cache" 'none' "$(q "${job}[\"cache-mode\"]")"
assert_eq "no secrets block is forwarded" 'null' "$(q "$job.secrets")"

assert_eq "manifest maps $component to its locked destination" "$destination" \
  "$(yq -r ".components.\"$component\".files.\"$source\"" "$manifest")"
assert_eq "$component ships exactly one file" '1' \
  "$(yq -r ".components.\"$component\".files | length" "$manifest")"
assert_eq "$component retires the public file name" "$previous_destination" \
  "$(yq -r ".components.\"$component\".\"previous-destinations\" | join(\",\")" "$manifest")"
assert_eq "$component requires no component (the reusable reads standards main)" '0' \
  "$(yq -r ".components.\"$component\".requires // [] | length" "$manifest")"

mapfile -t all_targets < <(yq -r '.targets | keys[]' "$manifest")

managing_targets=()
locally_owned_targets=()
for target in "${all_targets[@]}"; do
  if [[ "$(yq -r ".targets.\"$target\".managed // [] | contains([\"$component\"])" "$manifest")" == true ]]; then
    managing_targets+=("$target")
  elif [[ "$(yq -r ".targets.\"$target\".\"locally-owned\" // {} | has(\"$component\")" "$manifest")" == true ]]; then
    locally_owned_targets+=("$target")
  fi
done

assert_nonzero 'at least one target manages the caller' "${#managing_targets[@]}"
assert_eq 'azure-iac and ci-workflows own dependabot-automerge locally' \
  'melodic-software/azure-iac,melodic-software/ci-workflows' \
  "$(printf '%s\n' "${locally_owned_targets[@]}" | sort | paste -sd, -)"

have_actionlint=0
if command -v actionlint >/dev/null 2>&1; then
  have_actionlint=1
else
  skip_case 'actionlint not installed; the materialized callers are not linted'
fi

for target in "${managing_targets[@]}" "${locally_owned_targets[@]}"; do
  consumer="$scratch/${target##*/}"
  make_repo "$consumer"
  git -C "$consumer" remote add origin "https://github.com/$target.git"
  bash distribution/sync-manifest.sh apply --target "$target" --target-root "$consumer" >/dev/null
  assert_exit "$target materializes" 0 "$?"
done

for target in "${locally_owned_targets[@]}"; do
  assert_file_absent "$target (locally-owned) receives no caller" "$scratch/${target##*/}/$destination"
done

for target in "${managing_targets[@]}"; do
  consumer="$scratch/${target##*/}"
  assert_file_exists "$target receives $destination" "$consumer/$destination"
  if cmp -s "$source" "$consumer/$destination"; then
    pass "$target receives the component bytes unchanged"
  else
    fail "$target receives the component bytes unchanged" "destination differs from $source"
  fi
  if [[ "$have_actionlint" -eq 1 ]]; then
    [[ -f "$consumer/$actionlint_config" ]] || cp "$actionlint_config" "$consumer/$actionlint_config"
    out="$(cd "$consumer" && actionlint -no-color 2>&1)"
    rc=$?
    assert_exit "$target lints clean after sync" 0 "$rc"
    assert_silent "$target sync emits no findings" "$out"
  fi
done

[[ $FAILED -eq 0 ]] || exit 1
