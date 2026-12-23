#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

for slice in security format format-grouped lint lint-grouped comment-lint guardrails; do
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
done < <(grep -hE '^\s*script:\s*' "$root"/components/lefthook/{security,format,format-grouped,lint,lint-grouped,comment-lint}.yaml | awk '{print $2}' | sort -u)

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

for slice in lint lint-grouped security comment-lint guardrails; do
  assert_eq "$slice.yaml never sets stage_fixed" '0' \
    "$(grep -c 'stage_fixed:' "$root/components/lefthook/$slice.yaml" || true)"
done

for flat_slice in format lint; do
  assert_eq "$flat_slice.yaml stays flat (zero group: keys for backward compatibility)" '0' \
    "$(grep -c '^ *group:' "$root/components/lefthook/$flat_slice.yaml" || true)"
done
assert_contains 'format-grouped.yaml declares standards-format group' \
  "$(cat "$root/components/lefthook/format-grouped.yaml")" 'name: standards-format'
assert_contains 'lint-grouped.yaml declares standards-lint group' \
  "$(cat "$root/components/lefthook/lint-grouped.yaml")" 'name: standards-lint'

remote_repo="$work/remote"
make_repo "$remote_repo"
mkdir -p "$remote_repo/components/lefthook" "$remote_repo/components/biome" "$remote_repo/components/path-detection" "$remote_repo/.github"
cp -R "$root/.lefthook" "$remote_repo/.lefthook"
cp -R "$root/components/max-file-lines" "$remote_repo/components/"
cp -R "$root/components/lefthook/lib" "$root/components/lefthook/comment-lint" \
  "$root/components/lefthook/guardrails" \
  "$remote_repo/components/lefthook/"
cp "$root"/components/lefthook/{security,format,format-grouped,lint,lint-grouped,comment-lint,guardrails}.yaml "$remote_repo/components/lefthook/"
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

all_five="$work/all-five"
make_repo "$all_five"
cat >"$all_five/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
      - components/lefthook/comment-lint.yaml
      - components/lefthook/guardrails.yaml
YAML
printf 'hello\n' >"$all_five/readme.txt"
git -C "$all_five" add readme.txt
(cd "$all_five" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches all 5 SRP remotes cleanly' 0 "$?"
(cd "$all_five" && lefthook run pre-commit --job standards-pre-commit-content >/dev/null 2>&1)
assert_exit 'standards-pre-commit-content passes on clean staged file' 0 "$?"
(cd "$all_five" && lefthook run pre-commit --job standards-comment-lint >/dev/null 2>&1)
assert_exit 'standards-comment-lint passes when comment_lint is off' 0 "$?"

sc_shims="$work/sc-shims"
mkdir -p "$sc_shims"
cat >"$sc_shims/shellcheck" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/shellcheck.log"
SH
chmod +x "$sc_shims/shellcheck"

merge_repo="$work/merge-shell"
make_repo "$merge_repo"
base_branch="$(git -C "$merge_repo" branch --show-current)"
cat >"$merge_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
printf '#!/usr/bin/env bash\necho base\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add lefthook.yml 'conflict file.sh'
git -C "$merge_repo" commit -q -m "base"
git -C "$merge_repo" checkout -q -b feat
printf '#!/usr/bin/env bash\necho feat\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add 'conflict file.sh'
git -C "$merge_repo" commit -q -m "feat change"
git -C "$merge_repo" checkout -q "$base_branch"
printf '#!/usr/bin/env bash\necho from-main\n' >"$merge_repo/from main.sh"
printf '#!/usr/bin/env bash\necho main\n' >"$merge_repo/conflict file.sh"
git -C "$merge_repo" add 'from main.sh' 'conflict file.sh'
git -C "$merge_repo" commit -q -m "main changes"
git -C "$merge_repo" checkout -q feat
(cd "$merge_repo" && lefthook install >/dev/null 2>&1)

git -C "$merge_repo" merge --no-commit --no-ff "$base_branch" >/dev/null 2>&1 || true
git -C "$merge_repo" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1
assert_exit 'merge left MERGE_HEAD active' 0 "$?"
printf '#!/usr/bin/env bash\necho resolved\n' >"$merge_repo/conflict file.sh"
printf '#!/usr/bin/env bash\necho quoted\n' >"$merge_repo/say\"hi.sh"
git -C "$merge_repo" add 'conflict file.sh' 'from main.sh' 'say"hi.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds on merge commit with resolved conflict' 0 "$?"
assert_file_exists 'shellcheck ran for conflict-resolved file' "$work/shellcheck.log"
assert_eq 'shellcheck linted conflict-resolved file with spaces' '1' "$(grep -Fxc 'conflict file.sh' "$work/shellcheck.log" || true)"
assert_eq 'shellcheck linted filename with double quote unescaped' '1' "$(grep -Fxc 'say"hi.sh' "$work/shellcheck.log" || true)"
assert_eq 'shellcheck skipped unchanged-from-main file during merge' '0' "$(grep -Fxc 'from main.sh' "$work/shellcheck.log" || true)"

git -C "$merge_repo" rm -qf -- 'say"hi.sh'
git -C "$merge_repo" checkout MERGE_HEAD -- 'conflict file.sh'
git -C "$merge_repo" add 'conflict file.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell exits 0 when all merged shell files match MERGE_HEAD' 0 "$?"
assert_file_absent 'shellcheck not invoked when no staged shell file differs from MERGE_HEAD' "$work/shellcheck.log"

git -C "$merge_repo" merge --abort
printf '#!/usr/bin/env bash\necho normal\n' >"$merge_repo/normal file.sh"
git -C "$merge_repo" add 'normal file.sh'
rm -f "$work/shellcheck.log"
(cd "$merge_repo" && PATH="$sc_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds on normal non-merge commit' 0 "$?"
assert_eq 'shellcheck linted normal staged file with spaces' '1' "$(grep -Fxc 'normal file.sh' "$work/shellcheck.log" || true)"

batch_dir="$work/sc-batches"
mkdir -p "$batch_dir"
sc_batch_shims="$work/sc-batch-shims"
mkdir -p "$sc_batch_shims"
cat >"$sc_batch_shims/shellcheck" <<SH
#!/usr/bin/env bash
out="\$(mktemp "$batch_dir/batch.XXXXXX")"
printf '%s\n' "\$@" >"\$out"
for arg in "\$@"; do
  if [[ "\$arg" == "fail target.sh" ]]; then
    exit 1
  fi
done
SH
chmod +x "$sc_batch_shims/shellcheck"

batch_repo="$work/batch-shell"
make_repo "$batch_repo"
cat >"$batch_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
(cd "$batch_repo" && lefthook install >/dev/null 2>&1)
for i in 1 2 3 4 5 6 7 8; do
  printf '#!/usr/bin/env bash\necho %s\n' "$i" >"$batch_repo/script-$i.sh"
done
printf '#!/usr/bin/env bash\necho space\n' >"$batch_repo/with space.sh"
printf '#!/usr/bin/env bash\necho quote\n' >"$batch_repo/has\"quote.sh"
git -C "$batch_repo" add script-*.sh 'with space.sh' 'has"quote.sh'
(cd "$batch_repo" && PATH="$sc_batch_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
assert_exit 'standards-lint-shell succeeds across parallel batches (>8 files)' 0 "$?"
batch_count="$(find "$batch_dir" -maxdepth 1 -name 'batch.*' | wc -l | tr -d ' ')"
assert_eq 'standards-lint-shell split 10 files into 2 parallel batches' '2' "$batch_count"
combined_batches="$work/sc-combined.log"
cat "$batch_dir"/batch.* >"$combined_batches"
assert_eq 'parallel batches linted file with spaces once' '1' "$(grep -Fxc 'with space.sh' "$combined_batches" || true)"
assert_eq 'parallel batches linted file with double quote once' '1' "$(grep -Fxc 'has"quote.sh' "$combined_batches" || true)"
assert_eq 'parallel batches linted all 10 staged scripts' '10' "$(grep -Ec '^(script-[1-8]|with space|has"quote)\.sh$' "$combined_batches" || true)"

rm -f "$batch_dir"/batch.*
printf '#!/usr/bin/env bash\necho fail\n' >"$batch_repo/fail target.sh"
git -C "$batch_repo" add 'fail target.sh'
(cd "$batch_repo" && PATH="$sc_batch_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
fail_rc="$?"
if [[ "$fail_rc" -ne 0 ]]; then
  pass 'standards-lint-shell propagates non-zero exit from parallel batch'
else
  fail 'standards-lint-shell propagated exit 0 despite failing parallel batch'
fi

grouped_repo="$work/grouped-piped"
make_repo "$grouped_repo"
cat >"$grouped_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format-grouped.yaml
      - components/lefthook/lint-grouped.yaml
pre-commit:
  piped: true
  exclude_tags:
    - typos
YAML
printf 'hello\n' >"$grouped_repo/readme.txt"
git -C "$grouped_repo" add readme.txt
(cd "$grouped_repo" && lefthook install >/dev/null 2>&1)
assert_exit 'lefthook install fetches grouped SRP remotes cleanly' 0 "$?"
(cd "$grouped_repo" && lefthook validate >/dev/null 2>&1)
assert_exit 'lefthook validate accepts piped grouped remotes' 0 "$?"
rm -f "$work/gitleaks.log" "$work/editorconfig-checker.log"
(cd "$grouped_repo" && PATH="$shims:$PATH" lefthook run pre-commit >/dev/null 2>&1)
assert_exit 'lefthook run pre-commit succeeds with piped grouped remotes' 0 "$?"
assert_file_exists 'grouped piped run executed gitleaks' "$work/gitleaks.log"
assert_file_exists 'grouped piped run executed editorconfig-checker' "$work/editorconfig-checker.log"

write_lines() {
  seq "$2" >"$1"
}

run_line_cap() {
  (cd "$cap_repo" && lefthook run pre-commit --job standards-max-file-lines 2>&1)
}

cap_repo="$work/line-cap"
make_repo "$cap_repo"
cat >"$cap_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/lint.yaml
YAML
write_lines "$cap_repo/near cap.txt" 990
write_lines "$cap_repo/old.txt" 1500
git -C "$cap_repo" add lefthook.yml 'near cap.txt' old.txt
git -C "$cap_repo" commit -q -m "base"
(cd "$cap_repo" && lefthook install >/dev/null 2>&1)

{ seq 1499 && echo edited; } >"$cap_repo/old.txt"
git -C "$cap_repo" add old.txt
cap_output="$(run_line_cap)"
assert_exit 'standards-max-file-lines passes a same-size edit of an old oversize file' 0 "$?"
assert_contains 'standards-max-file-lines names its base and count' "$cap_output" 'base: HEAD): 1 file(s) checked (0 excluded), 0 finding(s).'

write_lines "$cap_repo/near cap.txt" 1010
git -C "$cap_repo" add 'near cap.txt'
cap_output="$(run_line_cap)"
assert_nonzero 'standards-max-file-lines fails a file that crosses the cap' "$?"
assert_contains 'standards-max-file-lines locates the crossing file' "$cap_output" 'near cap.txt:1001: max-file-lines-exceeded: grew from 990 to 1010 lines'
assert_not_contains 'standards-max-file-lines leaves the old oversize file alone' "$cap_output" 'old.txt:'

sed 's/lint\.yaml/lint-grouped.yaml/' "$cap_repo/lefthook.yml" >"$cap_repo/lefthook-grouped.yml"
mv "$cap_repo/lefthook-grouped.yml" "$cap_repo/lefthook.yml"
cap_output="$(run_line_cap)"
assert_nonzero 'standards-max-file-lines fails a crossing file from the grouped slice' "$?"
assert_contains 'the grouped slice locates the crossing file' "$cap_output" 'near cap.txt:1001: max-file-lines-exceeded:'

no_node_path="$work/no-node"
mkdir -p "$no_node_path"
for tool in bash git printf tr sed; do
  ln -s "$(type -P "$tool")" "$no_node_path/$tool"
done
cap_script="$(find "$cap_repo/.git/info/lefthook-remotes" -name 'standards-max-file-lines.sh' | head -n 1)"
cap_output="$(cd "$cap_repo" && env -u AI_AGENT -u CLAUDECODE PATH="$no_node_path" "$no_node_path/bash" "$cap_script" old.txt 2>&1)"
assert_exit 'standards-max-file-lines lets a person commit without node' 0 "$?"
assert_contains 'standards-max-file-lines says it did not run without node' "$cap_output" 'NOTICE: node missing'
cap_output="$(cd "$cap_repo" && env CLAUDECODE=1 PATH="$no_node_path" "$no_node_path/bash" "$cap_script" old.txt 2>&1)"
assert_exit 'standards-max-file-lines fails an agent commit without node' 1 "$?"

biome_shims="$work/biome-shims"
mkdir -p "$biome_shims"
cat >"$biome_shims/biome" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/biome-format.log"
SH
chmod +x "$biome_shims/biome"

fmt_disabled_repo="$work/fmt-disabled"
make_repo "$fmt_disabled_repo"
cat >"$fmt_disabled_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/format.yaml
YAML
cat >"$fmt_disabled_repo/biome.jsonc" <<'JSONC'
{
  // Comment and trailing comma matching dotfiles/standards JSONC configs
  "formatter": {
    "enabled": false,
  },
}
JSONC
printf 'const x=1;\n' >"$fmt_disabled_repo/app.js"
git -C "$fmt_disabled_repo" add biome.jsonc app.js
(cd "$fmt_disabled_repo" && lefthook install >/dev/null 2>&1)
rm -f "$work/biome-format.log"
(cd "$fmt_disabled_repo" && PATH="$biome_shims:$PATH" lefthook run pre-commit --job standards-format-js >/dev/null 2>&1)
assert_exit 'standards-format-js exits 0 when JSONC biome.jsonc sets formatter.enabled false' 0 "$?"
assert_file_absent 'standards-format-js skips biome invocation when formatter.enabled is false' "$work/biome-format.log"

cat >"$fmt_disabled_repo/biome.jsonc" <<'JSONC'
{
  // Comment + trailing comma, formatter left enabled (default)
  "root": true,
  "files": {
    "includes": ["**", "!**/packages.lock.json",],
  },
}
JSONC
git -C "$fmt_disabled_repo" add biome.jsonc app.js
rm -f "$work/biome-format.log"
(cd "$fmt_disabled_repo" && PATH="$biome_shims:$PATH" lefthook run pre-commit --job standards-format-js >/dev/null 2>&1)
assert_exit 'standards-format-js exits 0 when JSONC biome.jsonc leaves formatter enabled' 0 "$?"
assert_file_exists 'standards-format-js invokes biome when formatter is enabled in JSONC' "$work/biome-format.log"

[[ $FAILED -eq 0 ]] || exit 1
