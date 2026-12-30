# shellcheck shell=bash

: "${root:?set root to the repository root before sourcing this file}"
# shellcheck source=components/lefthook/lib/check-defaults-fixture.sh
source "$root/components/lefthook/lib/check-defaults-fixture.sh"

make_standards_remote() {
  local remote="$1"
  make_repo "$remote"
  mkdir -p "$remote/components/lefthook" "$remote/components/biome" "$remote/components/path-detection" "$remote/.github"
  cp -R "$root/.lefthook" "$remote/.lefthook"
  cp -R "$root/components/ast-grep" "$root/components/max-file-lines" \
    "$root/components/literal-ban-policy" "$root/components/psscriptanalyzer" \
    "$root/components/shared-files" "$remote/components/"
  cp -R "$root/components/lefthook/lib" "$root/components/lefthook/comment-lint" \
    "$root/components/lefthook/guardrails" "$root/components/lefthook/worktree" \
    "$remote/components/lefthook/"
  cp "$root"/components/lefthook/*.yaml "$remote/components/lefthook/"
  cp "$root/components/path-detection/machine-path-patterns.sh" "$remote/components/path-detection/"
  cp "$root/.gitleaks.toml" "$root/.editorconfig-checker.json" "$root/_typos.toml" \
    "$root/.markdownlint-cli2.jsonc" "$root/.shellcheckrc" "$root/.yamllint.yaml" "$root/ruff.toml" "$root/biome.jsonc" \
    "$root/.hadolint.yaml" "$root/lychee.toml" "$root/package.json" "$remote/"
  cp "$root/.github/actionlint.yaml" "$root/.github/zizmor.yaml" "$remote/.github/"
  cp "$root"/components/biome/{biome,biome-complexity}.json "$remote/components/biome/"
  write_check_defaults "$remote"
  git -C "$remote" add -A
  git -C "$remote" commit -q -m "seed remote"
}
