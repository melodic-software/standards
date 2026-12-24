#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/standards-remote.sh
source "$root/components/lefthook/lib/standards-remote.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

remote_repo="$work/remote"
make_standards_remote "$remote_repo"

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

git -C "$all_five" commit -q -m "feat: placeholder commit" --no-verify
id_out="$(cd "$all_five" && printf 'refs/heads/main %s refs/heads/main 0000000000000000000000000000000000000000\n' "$(git rev-parse HEAD)" |
  lefthook run pre-push --job standards-pre-push-identity 2>&1)"
assert_nonzero 'standards-pre-push-identity blocks placeholder make_repo identity' "$?"
assert_contains 'standards-pre-push-identity names the placeholder email' "$id_out" 't@example.local'
git -C "$all_five" config user.name "Jane Doe"
git -C "$all_five" config user.email "jane@melodic.software"
git -C "$all_five" commit -q --amend --reset-author --no-edit --no-verify
base_id="$(git -C "$all_five" rev-parse HEAD~1)"
(cd "$all_five" && printf 'refs/heads/main %s refs/heads/main %s\n' "$(git rev-parse HEAD)" "$base_id" |
  lefthook run pre-push --job standards-pre-push-identity >/dev/null 2>&1)
assert_exit 'standards-pre-push-identity passes a real author identity' 0 "$?"

default_repo="$work/default-secrets"
make_repo "$default_repo"
cat >"$default_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/default.yaml
YAML
(cd "$default_repo" && lefthook install >/dev/null 2>&1)

mkdir -p "$default_repo/.github/workflows"
printf 'jobs:\n  a:\n    runs-on: ubuntu-latest\n' >"$default_repo/.github/workflows/ci.yml"
git -C "$default_repo" add .github
literal_out="$(cd "$default_repo" && lefthook run pre-commit --job standards-literal-ban 2>&1)"
assert_nonzero 'standards-literal-ban runs from the copied standards repository' "$?"
assert_contains 'standards-literal-ban names the banned label from there' "$literal_out" 'ci.yml:3: floating-runner-latest'
git -C "$default_repo" rm -qrf .github

check_default_refuses_secret() {
  local label="$1" file="$2" content="$3" fake_pat hook_out
  fake_pat="ghp_$(printf 'aB3%.0s' {1..12})"
  printf '%b\n' "${content/SECRET/"$fake_pat"}" >"$default_repo/$file"
  git -C "$default_repo" add "$file"
  hook_out="$(cd "$default_repo" && lefthook run pre-commit --job standards-pre-commit-content 2>&1)"
  assert_nonzero "default.yaml refuses a secret $label" "$?"
  assert_contains "default.yaml names the file with a secret $label" "$hook_out" "$file"
  git -C "$default_repo" rm -qf "$file"
}
check_default_refuses_secret 'in a file with a NUL byte' data.bin '\0token=SECRET'
check_default_refuses_secret 'in a lock file, which Gitleaks leaves out' package-lock.json '{"token": "SECRET"}'

sc_shims="$work/sc-shims"
mkdir -p "$sc_shims"
cat >"$sc_shims/shellcheck" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >>"$work/shellcheck.log"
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
assert_exit 'standards-lint-shell succeeds across parallel processes' 0 "$?"
batch_count="$(find "$batch_dir" -maxdepth 1 -name 'batch.*' | wc -l | tr -d ' ')"
assert_eq 'standards-lint-shell starts one process for each of 10 files' '10' "$batch_count"
combined_batches="$work/sc-combined.log"
cat "$batch_dir"/batch.* >"$combined_batches"
assert_eq 'parallel processes linted file with spaces once' '1' "$(grep -Fxc 'with space.sh' "$combined_batches" || true)"
assert_eq 'parallel processes linted file with double quote once' '1' "$(grep -Fxc 'has"quote.sh' "$combined_batches" || true)"
assert_eq 'parallel processes linted all 10 staged scripts' '10' "$(grep -Ec '^(script-[1-8]|with space|has"quote)\.sh$' "$combined_batches" || true)"

rm -f "$batch_dir"/batch.*
printf '#!/usr/bin/env bash\necho fail\n' >"$batch_repo/fail target.sh"
git -C "$batch_repo" add 'fail target.sh'
(cd "$batch_repo" && PATH="$sc_batch_shims:$PATH" lefthook run pre-commit --job standards-lint-shell >/dev/null 2>&1)
fail_rc="$?"
if [[ "$fail_rc" -eq 0 ]]; then
  fail 'standards-lint-shell propagated exit 0 despite a failing parallel process'
else
  pass 'standards-lint-shell propagates non-zero exit from a parallel process'
fi

extensionless_repo="$work/extensionless"
make_repo "$extensionless_repo"
mkdir -p "$extensionless_repo/evals/fixtures.d"
printf '#!/bin/sh\necho sh\n' | tee "$extensionless_repo/sh-tool" "$extensionless_repo/evals/fixtures.d/deep-tool" >"$extensionless_repo/template.tmpl"
cp "$extensionless_repo/sh-tool" "$extensionless_repo/evals/run.sh"
printf '#!/usr/bin/env bash\necho bash\n' >"$extensionless_repo/bash-tool"
printf '#!/usr/bin/env python3\nprint(1)\n' >"$extensionless_repo/python-tool"
ln -s sh-tool "$extensionless_repo/linked-tool"
extensionless_tools="$work/extensionless-tools"
mkdir -p "$extensionless_tools"
for tool in shellcheck shfmt; do
  cat >"$extensionless_tools/$tool" <<SH
#!/bin/sh
printf '%s\n' "\$@" >>"$work/$tool-extensionless.log"
SH
  chmod +x "$extensionless_tools/$tool"
done

check_extensionless_jobs() {
  local format_slice="$1" lint_slice="$2" pair slice job tool log
  cat >"$extensionless_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
glob_matcher: doublestar
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/$format_slice.yaml
      - components/lefthook/$lint_slice.yaml
YAML
  git -C "$extensionless_repo" add .
  (cd "$extensionless_repo" && lefthook install >/dev/null 2>&1)
  for pair in "$format_slice:format-shell:shfmt" "$lint_slice:lint-shell:shellcheck"; do
    IFS=: read -r slice job tool <<<"$pair"
    log="$work/$tool-extensionless.log"
    rm -f "$log"
    (cd "$extensionless_repo" && PATH="$extensionless_tools:$PATH" lefthook run pre-commit --job "standards-$job-extensionless" >/dev/null 2>&1)
    assert_exit "$slice.yaml: standards-$job-extensionless succeeds" 0 "$?"
    assert_eq "$slice.yaml: standards-$job-extensionless checks only the sh and bash scripts" \
      $'bash-tool\nevals/fixtures.d/deep-tool\nsh-tool' "$(awk '/^-/ { files = $0 == "--"; next } files' "$log" | LC_ALL=C sort)"
    rm -f "$log"
    (cd "$extensionless_repo" && PATH="$extensionless_tools:$PATH" lefthook run pre-commit --tag "$tool" --file evals/run.sh --file template.tmpl >/dev/null 2>&1)
    assert_exit "$slice.yaml: the $tool jobs succeed without an extensionless file" 0 "$?"
    assert_eq "$slice.yaml: the $tool jobs start once, for the .sh file" 'evals/run.sh' "$(sed '/^-/d; /^gcc$/d; /shellcheckrc$/d' "$log")"
  done
}
check_extensionless_jobs format lint
check_extensionless_jobs format-grouped lint-grouped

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

default_repo="$work/default"
default_tools="$work/default-tools"
make_repo "$default_repo"
mkdir -p "$default_repo/repos" "$default_repo/captured" "$default_tools"
cat >"$default_tools/shfmt" <<'SH'
#!/usr/bin/env bash
sleep 0.3
sed -i.orig 's/\t/  /' "${@: -1}"
rm "${@: -1}.orig"
SH
cat >"$default_tools/shellcheck" <<'SH'
#!/usr/bin/env bash
! grep $'\t' "${@: -1}"
SH
cat >"$default_tools/markdownlint-cli2" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$@" >"$work/markdownlint.log"
SH
chmod +x "$default_tools"/*

default_commit() {
  local excluded="$1" log
  cat >"$default_repo/lefthook.yml" <<YAML
min_version: "2.0.5"
glob_matcher: doublestar
remotes:
  - git_url: $remote_repo
    configs:
      - components/lefthook/default.yaml
pre-commit:
  parallel: true
  exclude_tags: [$excluded]
  exclude: ["captured/**"]
  jobs:
    - name: standards-pipeline
      group:
        jobs:
          - name: standards-format
            group:
              jobs:
                - name: standards-format-markdown
                  exclude:
                    - "repos/*.md"
                - name: standards-format-js
                  exclude:
                    - "generated/**"
YAML
  rm -f "$work"/{markdownlint,typos,gitleaks}.log
  printf 'line\n' | tee -a "$default_repo/notes.md" "$default_repo/captured/page.md" >>"$default_repo/repos/map.md"
  printf '#!/usr/bin/env bash\nif true; then\n\techo %s\nfi\n' "$RANDOM" >"$default_repo/tabs.sh"
  chmod +x "$default_repo/tabs.sh"
  git -C "$default_repo" add .
  (cd "$default_repo" && lefthook install >/dev/null 2>&1)
  log="$(PATH="$default_tools:$shims:$PATH" git -C "$default_repo" commit -m 'test: commit a script' 2>&1)"
  log="exit $?: $log"
  assert_contains "default.yaml formats before it lints under parallel: true, excluding [$excluded]" "$log" 'exit 0: '
  assert_eq "default.yaml commits the formatted script, excluding [$excluded]" \
    '  echo' "$(git -C "$default_repo" show HEAD:tabs.sh | grep -o '^[[:space:]]*echo')"
}

default_commit ''
pipeline_repo="$work/pipeline"
make_repo "$pipeline_repo"
cp "$root/components/lefthook/pipeline.yaml" "$pipeline_repo/lefthook.yml"
js_exclude='.. | objects | select(.name? == "standards-format-js") | .exclude'
assert_eq 'a nested exclude leaves the job once, with its own body' \
  '["standards-format-markdown.sh",["repos/*.md"]]' \
  "$(cd "$default_repo" && lefthook dump --format json | jq -c '[.. | objects | select(.name? == "standards-format-markdown") | .script, .exclude]')"
assert_eq 'Lefthook keeps the shared exclude when lefthook.yml sets one for the same job, as the README says' \
  "$(cd "$pipeline_repo" && lefthook dump --format json | jq -c "$js_exclude")" \
  "$(cd "$default_repo" && lefthook dump --format json | jq -c "$js_exclude")"
assert_contains 'the markdown job reads a file outside the nested exclude' "$(cat "$work/markdownlint.log")" 'notes.md'
assert_not_contains 'the nested exclude skips a file' "$(cat "$work/markdownlint.log")" 'repos/map.md'
assert_not_contains 'a hook-level exclude reaches the nested jobs' "$(cat "$work/markdownlint.log" "$work/typos.log")" 'captured/page.md'
assert_file_exists 'the secret scan runs beside a hook-level exclude' "$work/gitleaks.log"
assert_file_exists 'the pipeline lint group runs typos' "$work/typos.log"
default_commit 'markdown, standards-typos'
assert_file_absent 'exclude_tags skips a nested job by tag' "$work/markdownlint.log"
assert_file_absent 'exclude_tags skips a nested job by name' "$work/typos.log"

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

[[ $FAILED -eq 0 ]] || exit 1
