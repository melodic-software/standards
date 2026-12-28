#!/usr/bin/env bash
set -uo pipefail

root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v yq >/dev/null 2>&1 || skip_suite 'Mike Farah yq v4 is not installed'
[[ "$(yq --version 2>/dev/null)" =~ version[[:space:]]+v?4\. ]] ||
  skip_suite 'Mike Farah yq v4 is required'

actual_manifest="$root/distribution/sync-manifest.yml"

managing_targets() {
  COMPONENT="$1" yq -o=json -I=0 \
    '[.targets | to_entries[] | select(.value.managed[]? == strenv(COMPONENT)) | .key]' \
    "$actual_manifest"
}

assert_eq 'runner-policy is not a sync component' 'false' \
  "$(yq -r '.components | has("runner-policy")' "$actual_manifest")"
assert_eq 'source Dependabot covers the runner-policy dependency root exactly once' '1' \
  "$(
    yq -r \
      '[.updates[] | select(.package-ecosystem == "npm") | (.directory, .directories[]) | select(. == "/components/runner-policy")] | length' \
      "$root/.github/dependabot.yml"
  )"

assert_eq 'psscriptanalyzer materializes only its settings' \
  '{"PSScriptAnalyzerSettings.psd1":"PSScriptAnalyzerSettings.psd1"}' \
  "$(yq -o=json -I=0 '.components.psscriptanalyzer.files' "$actual_manifest")"
assert_eq 'the TypeScript base goes only to repositories with a tsconfig of their own' \
  '["melodic-software/agent-prompts","melodic-software/automation-console","melodic-software/ci-workflows","melodic-software/claude-code-plugins","melodic-software/games","melodic-software/mcp-servers"]' \
  "$(managing_targets tsconfig)"
assert_eq 'the trusted accounts go only to the repositories that consume a synced copy' \
  '["melodic-software/claude-code-plugins","melodic-software/github-iac"]' "$(managing_targets trusted-actors)"
assert_eq 'the check defaults go only to the repository that resolves the check options' \
  '["melodic-software/ci-workflows"]' "$(managing_targets check-defaults)"
for component in actions-lock-engine github-actions-workflow-yaml runner-roles-engine; do
  assert_eq "$component goes only to ci-workflows" \
    '["melodic-software/ci-workflows"]' "$(managing_targets "$component")"
done
assert_eq 'winget-exit-codes goes only to dotfiles and provisioning' \
  '["melodic-software/dotfiles","melodic-software/provisioning"]' "$(managing_targets winget-exit-codes)"
assert_eq 'pr-review-version-bump-caller covers dotfiles, github-iac, and provisioning' \
  '["melodic-software/dotfiles","melodic-software/github-iac","melodic-software/provisioning"]' \
  "$(managing_targets pr-review-version-bump-caller)"
for component in comment-lint-engine hook-library lefthook-lib path-detection worktree-reap; do
  assert_eq "$component is no longer synced to the frozen plugin repository" 'false' \
    "$(COMPONENT="$component" yq -r '.targets."melodic-software/claude-code-plugins".managed | contains([strenv(COMPONENT)])' "$actual_manifest")"
done

unsynced_files() {
  git -C "$root" ls-files -- "$2" |
    grep -vE '(/test[_-][^/]*|\.test\.sh|-test-fixtures\.sh|/README\.md)$|/fixtures/' |
    grep -vxFf <(COMPONENT="$1" yq -r '.components[strenv(COMPONENT)].files | keys[]' "$actual_manifest")
}
assert_eq 'the plugin gets every engine file except the warm process' \
  $'comment-lint-warm.py\ncomment-lint-warm.sh' \
  "$(unsynced_files comment-lint-engine components/lefthook/comment-lint | sed 's|.*/||')"
assert_eq 'the plugin gets every reaper file except yaml-subset.awk (synced from lefthook-lib)' \
  'yaml-subset.awk' \
  "$(unsynced_files worktree-reap components/worktree-reap | sed 's|.*/||')"
cmp -s "$root/components/lefthook/lib/yaml-subset.awk" "$root/components/worktree-reap/lib/yaml-subset.awk"
assert_exit 'worktree-reap yaml-subset.awk archive copy stays byte-identical to canonical lefthook/lib/yaml-subset.awk' 0 "$?"
assert_eq 'the plugin gets every content hook file except the identity guard and the test samples' \
  $'commit-identity.awk\npre-push-identity.sh\nsecret-rule-samples.py' \
  "$(unsynced_files hook-library components/lefthook/guardrails | sed 's|.*/||')"

assert_eq 'Ruff materializes at its root-canonical discovery path' \
  'ruff.toml' \
  "$(yq -r '.components.ruff.files."ruff.toml"' "$actual_manifest")"
assert_eq 'dotfiles enrolls the managed Python component exactly once: ruff' '1' \
  "$(yq -r \
    '[.targets."melodic-software/dotfiles".managed[] | select(. == "ruff")] | length' \
    "$actual_manifest")"

assert_eq 'Go analysis materializes at the root discovery path' \
  '.golangci.yml' \
  "$(yq -r '.components.go-analysis.files.".golangci.yml"' "$actual_manifest")"
assert_eq 'dotfiles enrolls the managed Go analyzer policy exactly once' '1' \
  "$(yq -r \
    '[.targets."melodic-software/dotfiles".managed[] | select(. == "go-analysis")] | length' \
    "$actual_manifest")"
assert_eq 'Go analysis covers exactly the dotfiles and gh-preflight targets' \
  '["melodic-software/dotfiles","melodic-software/gh-preflight"]' "$(managing_targets go-analysis)"

assert_eq 'the Biome base goes only to repositories with a Biome config of their own' \
  '["melodic-software/agent-prompts","melodic-software/automation-console","melodic-software/azure-iac","melodic-software/ci-workflows","melodic-software/claude-code-account-rotation","melodic-software/claude-code-plugins","melodic-software/dotfiles","melodic-software/game-studio","melodic-software/games","melodic-software/knowledge-corpus","melodic-software/mcp-servers","melodic-software/songwriting"]' \
  "$(managing_targets biome)"
assert_eq 'api-rate-guard covers ci-workflows and claude-code-plugins' \
  '["melodic-software/ci-workflows","melodic-software/claude-code-plugins"]' \
  "$(managing_targets api-rate-guard)"
assert_eq 'dependabot-github-actions covers the four pure github-actions repositories' \
  '["melodic-software/.github","melodic-software/control-hub","melodic-software/knowledge-corpus","melodic-software/pr-pipeline-sandbox"]' \
  "$(managing_targets dependabot-github-actions)"
assert_eq 'gardening-schedule-caller goes only to the approved targets' \
  '["melodic-software/.github","melodic-software/agent-prompts","melodic-software/automation-console","melodic-software/claude-code-account-rotation","melodic-software/games","melodic-software/gh-preflight","melodic-software/mcp-servers","melodic-software/pr-pipeline-sandbox"]' \
  "$(managing_targets gardening-schedule-caller)"
assert_eq 'github-actions-vocabulary goes to automation-console' \
  '["melodic-software/automation-console"]' \
  "$(managing_targets github-actions-vocabulary)"
assert_eq 'policy-ratchets-schema goes to automation-console and ci-workflows' \
  '["melodic-software/automation-console","melodic-software/ci-workflows"]' \
  "$(managing_targets policy-ratchets-schema)"
assert_eq 'lefthook-config covers the nine standard stub repositories' \
  '["melodic-software/.github","melodic-software/azure-iac","melodic-software/claude-code-account-rotation","melodic-software/dotfiles","melodic-software/gh-preflight","melodic-software/github-iac","melodic-software/mcp-servers","melodic-software/pr-pipeline-sandbox","melodic-software/songwriting"]' \
  "$(managing_targets lefthook-config)"
assert_eq 'lefthook-config-extras covers automation-console and ci-workflows' \
  '["melodic-software/automation-console","melodic-software/ci-workflows"]' \
  "$(managing_targets lefthook-config-extras)"
for enrolled in ad-hoc-agent-caller command-label-caller; do
  assert_eq "melodic-software/game-studio enrolls $enrolled" '1' \
    "$(COMPONENT="$enrolled" yq -r \
      '[.targets."melodic-software/game-studio".managed[] | select(. == strenv(COMPONENT))] | length' \
      "$actual_manifest")"
done
for deferred in work-admission-caller work-implement-caller; do
  assert_eq "melodic-software/game-studio keeps $deferred deferred" '0' \
    "$(COMPONENT="$deferred" yq -r \
      '[.targets."melodic-software/game-studio".managed[] | select(. == strenv(COMPONENT))] | length' \
      "$actual_manifest")"
done
for enrolled in ad-hoc-agent-caller command-label-caller gardening-schedule-caller \
  stateful-verify-caller work-implement-caller; do
  assert_eq "melodic-software/games enrolls $enrolled" '1' \
    "$(COMPONENT="$enrolled" yq -r \
      '[.targets."melodic-software/games".managed[] | select(. == strenv(COMPONENT))] | length' \
      "$actual_manifest")"
done
assert_eq 'melodic-software/games keeps work-admission-caller deferred' '0' \
  "$(yq -r \
    '[.targets."melodic-software/games".managed[] | select(. == "work-admission-caller")] | length' \
    "$actual_manifest")"

for component in agent-orientation engineering-standards filing-guide review-instructions \
  actionlint editorconfig-checker gitleaks lefthook-base lefthook-powershell lefthook-python \
  lefthook-shellcheck markdownlint shellcheck typos pyright dependabot-policy pr-body-contract-rule \
  pr-check-contract-canary-caller pr-review-canary-caller silent-revert-canary-caller \
  silent-revert-canary-fleet-caller silent-revert-canary-main-caller \
  comment-policy commit-convention policy-ratchets-engine; do
  assert_eq "no component named $component exists (retired)" '0' \
    "$(COMPONENT="$component" yq -r '[.components | keys[] | select(. == strenv(COMPONENT))] | length' \
      "$actual_manifest")"
done

[[ $FAILED -eq 0 ]] || exit 1
