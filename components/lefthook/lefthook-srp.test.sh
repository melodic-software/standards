#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

for slice in security format lint comment-lint guardrails instruction-placement; do
  file="$root/components/lefthook/$slice.yaml"
  assert_file_exists "components/lefthook/$slice.yaml exists" "$file"
  assert_eq "components/lefthook/$slice.yaml declares no skip" \
    '0' "$(grep -c '^ *skip:' "$file" || true)"
  assert_eq "components/lefthook/$slice.yaml declares no top-level min_version/glob_matcher/assert_lefthook_installed" \
    '0' "$(grep -cE '^(min_version|glob_matcher|assert_lefthook_installed|output|colors):' "$file" || true)"

  repo="$work/validate-$slice"
  make_repo "$repo"
  mkdir -p "$repo/.lefthook"
  cp "$file" "$repo/.lefthook/$slice.yaml"
  printf 'extends:\n  - .lefthook/%s.yaml\n' "$slice" >"$repo/lefthook.yml"
  (cd "$repo" && lefthook validate >/dev/null 2>&1)
  assert_exit "lefthook validate accepts components/lefthook/$slice.yaml" 0 "$?"
done

assert_contains 'standards-gitleaks.sh passes --redact' \
  "$(cat "$root/.lefthook/pre-commit/standards-gitleaks.sh")" '--redact'

while IFS= read -r script; do
  target="$root/.lefthook/pre-commit/$script"
  assert_file_exists ".lefthook/pre-commit/$script exists" "$target"
  if [[ -x "$target" ]]; then
    pass ".lefthook/pre-commit/$script is executable"
  else
    fail ".lefthook/pre-commit/$script is not executable"
  fi
done < <(grep -hE '^\s*script:\s*' "$root"/components/lefthook/{security,format,lint,comment-lint,instruction-placement}.yaml | awk '{print $2}' | sort -u)

for pair in \
  "commit-msg/standards-commit-msg-convention.sh" \
  "pre-commit/standards-pre-commit-content.sh" \
  "pre-push/standards-pre-push-content.sh"; do
  target="$root/.lefthook/$pair"
  assert_file_exists ".lefthook/$pair exists" "$target"
  if [[ -x "$target" ]]; then
    pass ".lefthook/$pair is executable"
  else
    fail ".lefthook/$pair is not executable"
  fi
done

for slice in lint security comment-lint guardrails instruction-placement; do
  assert_eq "$slice.yaml never sets stage_fixed" '0' \
    "$(grep -c 'stage_fixed:' "$root/components/lefthook/$slice.yaml" || true)"
done

remote_repo="$work/remote"
make_repo "$remote_repo"
mkdir -p "$remote_repo/components/lefthook" "$remote_repo/components/biome" "$remote_repo/components/path-detection" "$remote_repo/.github"
cp -R "$root/.lefthook" "$remote_repo/.lefthook"
cp -R "$root/components/lefthook/lib" "$root/components/lefthook/comment-lint" \
  "$root/components/lefthook/guardrails" "$root/components/lefthook/instruction-placement" \
  "$remote_repo/components/lefthook/"
cp "$root"/components/lefthook/{security,format,lint,comment-lint,guardrails,instruction-placement}.yaml "$remote_repo/components/lefthook/"
cp "$root/components/path-detection/machine-path-patterns.sh" "$remote_repo/components/path-detection/"
cp "$root/.gitleaks.toml" "$root/.editorconfig-checker.json" "$root/_typos.toml" \
  "$root/.markdownlint-cli2.jsonc" "$root/.shellcheckrc" "$root/ruff.toml" "$remote_repo/"
cp "$root/.github/actionlint.yaml" "$remote_repo/.github/"
cp "$root/components/biome/biome.json" "$remote_repo/components/biome/"
git -C "$remote_repo" add -A
git -C "$remote_repo" commit -q -m "seed remote"

shims="$work/shims"
mkdir -p "$shims"
for tool in gitleaks editorconfig-checker typos; do
  cat >"$shims/$tool" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/$tool.log"
SH
  chmod +x "$shims/$tool"
done

consumer="$work/consumer"
make_repo "$consumer"
cat >"$consumer/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/lint.yaml
pre-commit:
  exclude_tags:
    - typos
YAML
printf 'hello\n' >"$consumer/readme.txt"
git -C "$consumer" add readme.txt
(cd "$consumer" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches SRP remotes cleanly' 0 "$?"
(cd "$consumer" && PATH="$shims:$PATH" lefthook run pre-commit >/dev/null 2>&1)
assert_exit 'lefthook run pre-commit succeeds with exclude_tags' 0 "$?"
assert_file_exists 'security (gitleaks) still ran' "$work/gitleaks.log"
assert_contains 'gitleaks received --redact' "$(cat "$work/gitleaks.log")" '--redact'
assert_file_absent 'typos was skipped by exclude_tags' "$work/typos.log"

consumer_typos="$work/consumer-typos"
make_repo "$consumer_typos"
cat >"$consumer_typos/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
sample_word="te""h"
printf '[default.extend-words]\n%s = "%s"\n' "$sample_word" "$sample_word" >"$consumer_typos/_typos.toml"
printf '%s word\n' "$sample_word" >"$consumer_typos/readme.txt"
git -C "$consumer_typos" add _typos.toml readme.txt
(cd "$consumer_typos" && lefthook install >/dev/null 2>&1)
(cd "$consumer_typos" && PATH="$shims:$PATH" lefthook run pre-commit --job standards-typos >/dev/null 2>&1)
assert_exit 'standards-typos succeeds with consumer _typos.toml' 0 "$?"
assert_eq 'standards-typos passes --config exactly once' '1' "$(grep -cx -- '--config' "$work/typos.log")"
assert_contains 'standards-typos passes --force-exclude' "$(cat "$work/typos.log")" '--force-exclude'
if command -v typos >/dev/null 2>&1; then
  (cd "$consumer_typos" && lefthook run pre-commit --job standards-typos >/dev/null 2>&1)
  assert_exit 'real typos merges consumer _typos.toml with standards --config' 0 "$?"
fi

ec_only_shims="$work/ec-only-shims"
mkdir -p "$ec_only_shims"
cat >"$ec_only_shims/ec" <<SH
#!/bin/sh
printf '%s\n' "\$@" >"$work/ec-alias.log"
SH
chmod +x "$ec_only_shims/ec"
ec_script="$(find "$consumer_typos/.git/info/lefthook-remotes" -name 'standards-editorconfig.sh' | head -n 1)"
(cd "$consumer_typos" && PATH="$ec_only_shims:/usr/bin:/bin" sh "$ec_script" readme.txt >/dev/null 2>&1)
assert_exit 'standards-editorconfig falls back to ec binary alias' 0 "$?"
assert_file_exists 'ec alias shim was invoked' "$work/ec-alias.log"

for srp_file in "$root"/components/lefthook/*.yaml; do
  assert_eq "${srp_file#"$root"/} declares no skip; the consumer owns that call" \
    '0' "$(grep -c '^ *skip:' "$srp_file" || true)"
done

no_biome_repo="$work/no-biome"
make_repo "$no_biome_repo"
cat >"$no_biome_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
YAML
printf '{\n  "version": 1\n}\n' >"$no_biome_repo/sample.json"
git -C "$no_biome_repo" add sample.json
(cd "$no_biome_repo" && lefthook install >/dev/null 2>&1)
(cd "$no_biome_repo" && lefthook run pre-commit --job standards-format-js >/dev/null 2>&1)
assert_exit 'standards-format-js skips cleanly when repo has no biome.json' 0 "$?"
assert_eq 'standards-format-js preserves 2-space JSON in non-Biome repo' '  "version": 1' "$(sed -n '2p' "$no_biome_repo/sample.json")"

all_six="$work/all-six"
make_repo "$all_six"
cat >"$all_six/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
      - components/lefthook/comment-lint.yaml
      - components/lefthook/guardrails.yaml
      - components/lefthook/instruction-placement.yaml
YAML
printf 'hello\n' >"$all_six/readme.txt"
git -C "$all_six" add readme.txt
(cd "$all_six" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches all 6 SRP remotes cleanly' 0 "$?"
(cd "$all_six" && lefthook run pre-commit --job standards-pre-commit-content >/dev/null 2>&1)
assert_exit 'standards-pre-commit-content passes on clean staged file' 0 "$?"
(cd "$all_six" && lefthook run pre-commit --job standards-instruction-index-check >/dev/null 2>&1)
assert_exit 'standards-instruction-index-check passes on clean repo' 0 "$?"
(cd "$all_six" && lefthook run pre-commit --job standards-instruction-glob-check >/dev/null 2>&1)
assert_exit 'standards-instruction-glob-check passes on clean repo' 0 "$?"
(cd "$all_six" && lefthook run pre-commit --job standards-comment-lint >/dev/null 2>&1)
assert_exit 'standards-comment-lint passes when comment_lint is off' 0 "$?"

[[ $FAILED -eq 0 ]] || exit 1
