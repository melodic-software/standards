#!/usr/bin/env bash
set -uo pipefail

root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

engine="$root/distribution/sync-manifest.sh"
tmp_root="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp_root"' EXIT

command -v yq >/dev/null 2>&1 || skip_suite 'Mike Farah yq v4 is not installed'
[[ "$(yq --version 2>/dev/null)" =~ version[[:space:]]+v?4\. ]] ||
  skip_suite 'Mike Farah yq v4 is required'
[[ -f "$root/distribution/node_modules/ajv/package.json" ]] || {
  echo 'ERROR: distribution dependencies are not installed (run npm ci --prefix distribution)' >&2
  exit 1
}

override_manifest() {
  cat <<'YAML'
version: 2

components:
  base:
    files:
      policy.txt: .policy
      scripts/check.sh: tools/check.sh
    previous-destinations:
      - legacy/policy
  consumer:
    files:
      consumer.txt: consumer.txt
    requires:
      - base

targets:
  alpha/one:
    managed:
      - base
      - consumer
    dest-overrides:
      base:
        policy.txt: dot_policy
        scripts/check.sh: dot_local/bin/executable_check.sh
  beta/two:
    managed:
      - base
      - consumer
YAML
}

make_source() {
  local dir="$1" manifest="$2"
  make_repo "$dir"
  mkdir -p "$dir/scripts"
  printf 'policy\n' >"$dir/policy.txt"
  printf 'consumer\n' >"$dir/consumer.txt"
  printf '#!/usr/bin/env bash\nprintf check\n' >"$dir/scripts/check.sh"
  printf '%s\n' "$manifest" >"$dir/manifest.yml"
  git -C "$dir" add policy.txt consumer.txt scripts/check.sh manifest.yml
  git -C "$dir" update-index --chmod=+x scripts/check.sh
  git -C "$dir" -c commit.gpgsign=false -c core.hooksPath= commit -m fixtures -q
}

make_target() {
  local dir="$1" target="$2"
  make_repo "$dir"
  git -C "$dir" remote add origin "https://github.com/$target.git"
}

run_engine() {
  local source="$1"
  shift
  "$engine" "$@" --source-root "$source" --manifest manifest.yml
}

schema_rc_for_yaml() {
  local yaml="$1" stderr_file="${2:-/dev/null}"
  { printf '%s\n' "$yaml" | yq eval -o=json -I=0 '.' -; } |
    node "$root/distribution/validate-sync-manifest.mjs" 2>"$stderr_file"
}

invalid_case() {
  local label="$1" bad_manifest="$2" needle="$3" agreement="${4:-structural}"
  local slug dir output status schema_status schema_err
  slug="${label//[^A-Za-z0-9]/-}"
  dir="$tmp_root/invalid-$slug"
  make_source "$dir" "$bad_manifest"
  if [[ "$agreement" == structural ]]; then
    schema_err="$tmp_root/schema-err-$slug"
    schema_rc_for_yaml "$bad_manifest" "$schema_err"
    schema_status=$?
    assert_nonzero "fixture-agreement: $label rejected by schema" "$schema_status"
  fi
  output="$(run_engine "$dir" validate 2>&1)"
  status=$?
  assert_nonzero "$label rejected by engine" "$status"
  assert_contains "$label engine diagnostic" "$output" "$needle"
}

manifest="$(override_manifest)"
schema_rc_for_yaml "$manifest" >/dev/null
assert_exit 'fixture-agreement: valid dest-overrides manifest accepted by schema' 0 "$?"

valid_src="$tmp_root/valid-src"
make_source "$valid_src" "$manifest"

out="$(run_engine "$valid_src" validate 2>&1)"
assert_exit 'dest-overrides manifest validates' 0 "$?"
assert_contains 'validate reports catalog size' "$out" '2 components, 2 targets'

out="$(run_engine "$valid_src" dest-paths --target alpha/one 2>&1)"
assert_exit 'dest-paths succeeds for target with dest-overrides' 0 "$?"
assert_eq 'dest-paths emits overridden paths for alpha/one' \
  $'consumer.txt\ndot_local/bin/executable_check.sh\ndot_policy' "$out"

out="$(run_engine "$valid_src" dest-paths --target beta/two 2>&1)"
assert_eq 'dest-paths emits default paths for target without overrides' \
  $'.policy\nconsumer.txt\ntools/check.sh' "$out"

out="$(run_engine "$valid_src" mappings --target alpha/one 2>&1)"
assert_contains 'mappings emits overridden policy path' "$out" \
  '- **base**: `policy.txt` → `dot_policy` (mode `100644`)'
assert_contains 'mappings emits overridden executable path' "$out" \
  '- **base**: `scripts/check.sh` → `dot_local/bin/executable_check.sh` (mode `100755`)'

out="$(run_engine "$valid_src" plan --targets alpha/one 2>&1)"
assert_contains 'plan shows overridden destination' "$out" '100644 policy.txt -> dot_policy'
assert_contains 'plan shows overridden executable destination' "$out" \
  '100755 scripts/check.sh -> dot_local/bin/executable_check.sh'

target_alpha="$tmp_root/target-alpha"
make_target "$target_alpha" alpha/one
out="$(run_engine "$valid_src" apply --target alpha/one --target-root "$target_alpha" 2>&1)"
assert_exit 'apply succeeds for target with dest-overrides' 0 "$?"
assert_file_exists 'apply writes overridden policy path' "$target_alpha/dot_policy"
assert_file_exists 'apply writes overridden executable path' "$target_alpha/dot_local/bin/executable_check.sh"
assert_file_exists 'apply writes non-overridden component at default path' "$target_alpha/consumer.txt"
assert_file_absent 'apply does not write default path when overridden' "$target_alpha/.policy"
assert_file_absent 'apply does not write default executable path when overridden' "$target_alpha/tools/check.sh"
if [[ "$(uname -s)" == Linux* ]]; then
  assert_eq 'overridden executable preserves 755 mode' 755 \
    "$(stat -c '%a' "$target_alpha/dot_local/bin/executable_check.sh")"
fi

target_beta="$tmp_root/target-beta"
make_target "$target_beta" beta/two
out="$(run_engine "$valid_src" apply --target beta/two --target-root "$target_beta" 2>&1)"
assert_exit 'apply succeeds for target without overrides' 0 "$?"
assert_file_exists 'beta target receives default policy path' "$target_beta/.policy"
assert_file_exists 'beta target receives default executable path' "$target_beta/tools/check.sh"

prod_dotfiles="$("$engine" dest-paths --source-root "$root" --target melodic-software/dotfiles 2>&1)"
assert_exit 'production dest-paths resolves dotfiles' 0 "$?"
assert_contains 'dotfiles resolves chezmoi markdownlint-home override' "$prod_dotfiles" \
  'dot_markdownlint-cli2.jsonc'
assert_contains 'dotfiles resolves chezmoi pages-publish override' "$prod_dotfiles" \
  'dot_local/bin/executable_pages-publish'
assert_contains 'dotfiles resolves winget-exit-codes override' "$prod_dotfiles" \
  'tools/user-packages/WinGetExitCodes.json'

prod_provisioning="$("$engine" dest-paths --source-root "$root" --target melodic-software/provisioning 2>&1)"
assert_contains 'provisioning resolves winget-exit-codes override' "$prod_provisioning" \
  'data/WinGetExitCodes.json'

prod_ci="$("$engine" dest-paths --source-root "$root" --target melodic-software/ci-workflows 2>&1)"
assert_contains 'ci-workflows resolves comment-hygiene override' "$prod_ci" \
  '.github/actions/check-comment-markers/comment-hygiene-patterns.sh'
assert_contains 'ci-workflows resolves path-detection override' "$prod_ci" \
  '.github/actions/check-machine-paths/machine-path-patterns.sh'

prod_plugins="$("$engine" dest-paths --source-root "$root" --target melodic-software/claude-code-plugins 2>&1)"
assert_contains 'claude-code-plugins resolves path-detection override' "$prod_plugins" \
  'plugins/guardrails/lib/path-detection/machine-path-patterns.sh'

prod_github_iac="$("$engine" dest-paths --source-root "$root" --target melodic-software/github-iac 2>&1)"
assert_contains 'github-iac resolves trusted-actors governance-verify override' "$prod_github_iac" \
  '.github/governance-verify/trusted-actors.json'

while read -r target path; do
  assert_contains "$target receives the configuration switches where its code reads them" \
    "$("$engine" dest-paths --source-root "$root" --target "melodic-software/$target" 2>&1)" "$path"
done <<'TARGETS'
claude-code-account-rotation src/ClaudeCodeAccountRotation.Core/Configuration/switches.json
github-iac .github/governance-verify/switches.json
TARGETS

for target in claude-code-plugins claude-code-proxy; do
  root_ruff_files="$("$engine" dest-paths --source-root "$root" --target "melodic-software/$target" 2>&1 |
    grep -E '^[^/]*ruff[^/]*$')"
  assert_eq "$target keeps its own ruff.toml and receives the shared rules beside it" \
    '.ruff-standards.toml' "$root_ruff_files"
done

bad="${manifest/'    dest-overrides:'$'\n''      base:'$'\n''        policy.txt: dot_policy'$'\n''        scripts/check.sh: dot_local/bin/executable_check.sh'/'    dest-overrides: {}'}"
invalid_case 'empty dest-overrides mapping' "$bad" \
  "target 'alpha/one' dest-overrides must be a non-empty mapping"

bad="${manifest/'    dest-overrides:'$'\n''      base:'$'\n''        policy.txt: dot_policy'$'\n''        scripts/check.sh: dot_local/bin/executable_check.sh'/'    dest-overrides: "oops"'}"
invalid_case 'dest-overrides is a scalar' "$bad" \
  "target 'alpha/one' dest-overrides must be a non-empty mapping"

bad="${manifest/'      base:'/'      ghost:'}"
invalid_case 'dest-overrides references unknown component' "$bad" \
  "target 'alpha/one' dest-overrides references unknown component 'ghost'" engine-only

bad_unmanaged="$(
  cat <<'YAML'
version: 2

components:
  base:
    files:
      policy.txt: .policy
  consumer:
    files:
      consumer.txt: consumer.txt
    requires:
      - base

targets:
  alpha/one:
    managed:
      - consumer
    locally-owned:
      base:
        reason: Keeps its own policy.
    dest-overrides:
      base:
        policy.txt: dot_policy
YAML
)"
invalid_case 'dest-overrides on locally-owned component' "$bad_unmanaged" \
  "target 'alpha/one' dest-overrides component 'base' is not managed by this target" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        missing.txt: dot_policy'}"
invalid_case 'dest-overrides references unknown source' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' references unknown source 'missing.txt'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: .policy'}"
invalid_case 'dest-overrides no-op matching default' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' source 'policy.txt' matches default destination '.policy'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: ../escape'}"
invalid_case 'dest-overrides unsafe traversal path' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' has unsafe destination path '../escape'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: .git/config'}"
invalid_case 'dest-overrides .git path' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' has unsafe destination path '.git/config'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: consumer.txt'}"
invalid_case 'dest-overrides collides with another managed component destination' "$bad" \
  "target 'alpha/one' destination 'consumer.txt' is owned by both 'base' and 'consumer'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: consumer.txt/nested'}"
invalid_case 'dest-overrides file/directory prefix conflict' "$bad" \
  "target 'alpha/one' destination 'consumer.txt' in 'consumer' has a file/directory conflict with 'consumer.txt/nested' in 'base'" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: legacy/policy'}"
invalid_case 'dest-overrides overlaps previous-destinations' "$bad" \
  "target 'alpha/one' previous destination 'legacy/policy' in 'base' overlaps effective destination 'legacy/policy' in 'base'" engine-only

bad="${manifest/'        policy.txt: dot_policy'$'\n''        scripts/check.sh: dot_local/bin/executable_check.sh'/'        scripts/check.sh: dot_local/bin/executable_check.sh'$'\n''        policy.txt: dot_policy'}"
invalid_case 'dest-overrides unsorted source keys' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' sources must be sorted" engine-only

bad="${manifest/'      base:'$'\n''        policy.txt: dot_policy'$'\n''        scripts/check.sh: dot_local/bin/executable_check.sh'/'      consumer:'$'\n''        consumer.txt: alt_consumer.txt'$'\n''      base:'$'\n''        policy.txt: dot_policy'}"
invalid_case 'dest-overrides unsorted component keys' "$bad" \
  "target 'alpha/one' dest-overrides components must be sorted" engine-only

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: "bad\npath"'}"
invalid_case 'dest-overrides control character in destination' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' paths may not contain control characters"

bad="${manifest/'        policy.txt: dot_policy'/'        policy.txt: 7'}"
invalid_case 'dest-overrides non-string destination' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' sources and destinations must be strings"

bad="${manifest/'        policy.txt: dot_policy'/'        "": dot_policy'}"
invalid_case 'dest-overrides empty source' "$bad" \
  "target 'alpha/one' dest-overrides component 'base' has unsafe source path ''"

locally_owned_manifest() {
  local override_dest="$1"
  cat <<YAML
version: 2

components:
  base:
    files:
      policy.txt: .policy
      scripts/check.sh: tools/check.sh
  consumer:
    files:
      consumer.txt: consumer.txt
    requires:
      - base

targets:
  alpha/one:
    managed:
      - consumer
    locally-owned:
      base:
        reason: Keeps its own policy.
    dest-overrides:
      consumer:
        consumer.txt: ${override_dest}
YAML
}

bad_local_exact="$(locally_owned_manifest '.policy')"
invalid_case 'dest-overrides exact collision with locally-owned destination' "$bad_local_exact" \
  "target 'alpha/one' destination '.policy' in 'consumer' overlaps locally-owned component 'base'" engine-only
plan_out="$(run_engine "$tmp_root/invalid-dest-overrides-exact-collision-with-locally-owned-destination" plan 2>&1)"
assert_nonzero 'plan rejects exact collision with locally-owned destination' "$?"
assert_contains 'plan exact locally-owned collision diagnostic' "$plan_out" \
  "overlaps locally-owned component 'base'"

bad_local_child="$(locally_owned_manifest '.policy/nested')"
invalid_case 'dest-overrides child path under locally-owned destination' "$bad_local_child" \
  "target 'alpha/one' destination '.policy/nested' in 'consumer' has a file/directory conflict with '.policy' in locally-owned 'base'" engine-only
plan_out="$(run_engine "$tmp_root/invalid-dest-overrides-child-path-under-locally-owned-destination" plan 2>&1)"
assert_nonzero 'plan rejects child path under locally-owned destination' "$?"
assert_contains 'plan child locally-owned conflict diagnostic' "$plan_out" \
  "file/directory conflict with '.policy' in locally-owned 'base'"

bad_local_parent="$(locally_owned_manifest 'tools')"
invalid_case 'dest-overrides parent directory of locally-owned destination' "$bad_local_parent" \
  "target 'alpha/one' destination 'tools' in 'consumer' has a file/directory conflict with 'tools/check.sh' in locally-owned 'base'" engine-only
plan_out="$(run_engine "$tmp_root/invalid-dest-overrides-parent-directory-of-locally-owned-destination" plan 2>&1)"
assert_nonzero 'plan rejects parent directory of locally-owned destination' "$?"
assert_contains 'plan parent locally-owned conflict diagnostic' "$plan_out" \
  "file/directory conflict with 'tools/check.sh' in locally-owned 'base'"

good_local_disjoint="$(locally_owned_manifest 'alt/consumer.txt')"
good_local_dir="$tmp_root/good-local-disjoint"
make_source "$good_local_dir" "$good_local_disjoint"
out="$(run_engine "$good_local_dir" dest-paths --target alpha/one 2>&1)"
assert_exit 'disjoint override alongside locally-owned component validates' 0 "$?"
assert_eq 'dest-paths excludes locally-owned destinations and emits overridden managed path' \
  'alt/consumer.txt' "$out"

[[ $FAILED -eq 0 ]] || exit 1
