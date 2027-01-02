#!/usr/bin/env bash
set -uo pipefail

root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
if [[ -n "${SYNC_ENGINE_PATH:-}" ]]; then
  if [[ "$SYNC_ENGINE_PATH" == /* || "$SYNC_ENGINE_PATH" =~ ^[A-Za-z]: ]]; then
    engine="$SYNC_ENGINE_PATH"
  else
    engine="$root/$SYNC_ENGINE_PATH"
  fi
else
  engine="$root/distribution/sync-manifest.sh"
fi
tmp_root="$(mktemp -d)" || exit 2
trap 'rm -rf "$tmp_root"' EXIT

command -v yq >/dev/null 2>&1 || skip_suite 'Mike Farah yq v4 is not installed'
[[ "$(yq --version 2>/dev/null)" =~ version[[:space:]]+v?4\. ]] ||
  skip_suite 'Mike Farah yq v4 is required'
[[ -f "$root/distribution/node_modules/ajv/package.json" ]] || {
  echo 'ERROR: distribution dependencies are not installed (run npm ci --prefix distribution)' >&2
  exit 1
}

valid_manifest() {
  cat <<'YAML'
version: 2

components:
  base:
    files:
      docs/guide/README.md: docs/guide/README.md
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
      - base
      - consumer
  beta/two:
    managed:
      - consumer
    locally-owned:
      base:
        reason: Keeps its own policy.
YAML
}

make_source() {
  local dir="$1" manifest="$2"
  make_repo "$dir"
  mkdir -p "$dir/docs/guide" "$dir/scripts"
  printf 'Guide\n' >"$dir/docs/guide/README.md"
  printf 'policy\n' >"$dir/policy.txt"
  printf 'consumer\n' >"$dir/consumer.txt"
  printf '#!/usr/bin/env bash\nprintf check\n' >"$dir/scripts/check.sh"
  printf '%s\n' "$manifest" >"$dir/manifest.yml"
  git -C "$dir" add docs/guide/README.md policy.txt consumer.txt scripts/check.sh manifest.yml
  git -C "$dir" update-index --chmod=+x scripts/check.sh
  git -C "$dir" commit -m fixtures -q
}

make_target() {
  local dir="$1" target="${2:-alpha/one}"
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
  local label="$1" bad_manifest="$2" needle="$3"
  local agreement="${4:-structural}"
  local schema_needle="${5:-}"
  local slug dir output status schema_status schema_err
  slug="${label//[^A-Za-z0-9]/-}"
  dir="$tmp_root/invalid-$slug"
  make_source "$dir" "$bad_manifest"
  if [[ "$agreement" == structural ]]; then
    schema_err="$tmp_root/schema-err-$slug"
    schema_rc_for_yaml "$bad_manifest" "$schema_err"
    schema_status=$?
    assert_nonzero "fixture-agreement: $label rejected by schema" "$schema_status"
    if [[ -n "$schema_needle" ]]; then
      assert_contains "$label schema diagnostic" "$(<"$schema_err")" "$schema_needle"
    fi
  fi
  output="$(run_engine "$dir" validate 2>&1)"
  status=$?
  assert_nonzero "fixture-agreement: $label rejected by engine" "$status"
  assert_contains "$label has a useful diagnostic" "$output" "$needle"
}

valid_case() {
  local label="$1" good_manifest="$2"
  local slug dir
  slug="${label//[^A-Za-z0-9]/-}"
  dir="$tmp_root/valid-$slug"
  make_source "$dir" "$good_manifest"
  schema_rc_for_yaml "$good_manifest" >/dev/null
  assert_exit "fixture-agreement: $label accepted by schema" 0 "$?"
  run_engine "$dir" validate >/dev/null 2>&1
  assert_exit "fixture-agreement: $label accepted by engine" 0 "$?"
}

manifest="$(valid_manifest)"
source_repo="$tmp_root/valid-source"
make_source "$source_repo" "$manifest"

schema_rc_for_yaml "$manifest" >/dev/null
rc=$?
assert_exit 'fixture-agreement: canonical fixture accepted by schema' 0 "$rc"

out="$(run_engine "$source_repo" validate 2>&1)"
rc=$?
assert_exit 'fixture-agreement: canonical fixture accepted by engine' 0 "$rc"
assert_contains 'validation reports catalog size' "$out" '2 components, 2 targets'

out="$(run_engine "$source_repo" matrix --targets ' beta/two , alpha/one ' 2>&1)"
rc=$?
assert_exit 'matrix accepts an exact whitespace-trimmed filter' 0 "$rc"
assert_eq 'matrix stays in manifest order' \
  '{"include":[{"repo":"alpha/one","repo_owner":"alpha","repo_name":"one","automerge":true},{"repo":"beta/two","repo_owner":"beta","repo_name":"two","automerge":true}]}' \
  "$out"

out="$(run_engine "$source_repo" plan --targets beta/two 2>&1)"
rc=$?
assert_exit 'filtered plan succeeds' 0 "$rc"
assert_contains 'plan logs managed mapping' "$out" 'consumer.txt -> consumer.txt'
assert_contains 'plan identifies local ownership' "$out" 'locally-owned base (not modified)'
assert_not_contains 'plan excludes unselected target' "$out" 'alpha/one'

out="$(run_engine "$source_repo" matrix --targets alpha/one 2>&1)"
rc=$?
assert_exit 'filtered matrix succeeds when the last manifest target is omitted' 0 "$rc"
assert_eq 'filtered matrix contains only the requested earlier target' \
  '{"include":[{"repo":"alpha/one","repo_owner":"alpha","repo_name":"one","automerge":true}]}' \
  "$out"

out="$(run_engine "$source_repo" plan --targets alpha/one 2>&1)"
rc=$?
assert_exit 'filtered plan succeeds when the last manifest target is omitted' 0 "$rc"
assert_contains 'earlier-target plan includes the requested target' "$out" 'alpha/one'
assert_not_contains 'earlier-target plan excludes the last manifest target' "$out" 'beta/two'

out="$(run_engine "$source_repo" mappings --target beta/two 2>&1)"
rc=$?
assert_exit 'managed mapping renderer succeeds' 0 "$rc"
assert_contains 'mapping renderer includes managed component' "$out" '**consumer**'
assert_not_contains 'mapping renderer excludes locally-owned payload' "$out" '**base**'

out="$(run_engine "$source_repo" dest-paths --target beta/two 2>&1)"
rc=$?
assert_exit 'dest-paths renderer succeeds' 0 "$rc"
assert_contains 'dest-paths includes managed destination' "$out" 'consumer.txt'
assert_not_contains 'dest-paths excludes Markdown chrome' "$out" '**'
assert_not_contains 'dest-paths excludes locally-owned destination' "$out" '.policy'

out="$(run_engine "$source_repo" dest-paths --target alpha/one 2>&1)"
rc=$?
assert_exit 'dest-paths multi-file target succeeds' 0 "$rc"
assert_eq 'dest-paths emits sorted unique destinations' \
  $'.policy\nconsumer.txt\ndocs/guide/README.md\ntools/check.sh' "$out"

out="$(run_engine "$source_repo" dest-paths --target unknown/repo 2>&1)"
rc=$?
assert_exit 'dest-paths unknown target is a successful no-op' 0 "$rc"
assert_eq 'dest-paths unknown target emits no paths' '' "$out"

out="$(run_engine "$source_repo" mappings --target alpha/one 2>&1)"
rc=$?
assert_exit 'full mappings render succeeds' 0 "$rc"
assert_eq 'mappings output is byte-exact' \
  '- **base**: `docs/guide/README.md` → `docs/guide/README.md` (mode `100644`)
- **base**: `policy.txt` → `.policy` (mode `100644`)
- **base**: `scripts/check.sh` → `tools/check.sh` (mode `100755`)
- **consumer**: `consumer.txt` → `consumer.txt` (mode `100644`)' \
  "$out"

out="$(run_engine "$source_repo" plan 2>&1)"
rc=$?
assert_exit 'full plan render succeeds' 0 "$rc"
assert_eq 'plan output is byte-exact' \
  'Distribution plan:
  Check shared-files.json at each repository root and update commits only for changed files.
## alpha/one
  automerge: true
  managed base:
    100644 docs/guide/README.md -> docs/guide/README.md
    100644 policy.txt -> .policy
    100755 scripts/check.sh -> tools/check.sh
  managed consumer:
    100644 consumer.txt -> consumer.txt
## beta/two
  automerge: true
  managed consumer:
    100644 consumer.txt -> consumer.txt
  locally-owned base (not modified)' \
  "$out"

target_repo="$tmp_root/target-beta"
make_target "$target_repo" beta/two
printf 'local policy\n' >"$target_repo/.policy"
git -C "$target_repo" add .policy
git -C "$target_repo" commit -m local -q
out="$(run_engine "$source_repo" apply --target beta/two --target-root "$target_repo" 2>&1)"
rc=$?
assert_exit 'apply accepts a dependency satisfied by locally-owned' 0 "$rc"
assert_eq 'managed file content copied' 'consumer' "$(tr -d '\r\n' <"$target_repo/consumer.txt")"
assert_eq 'locally-owned file remains untouched' 'local policy' "$(tr -d '\r\n' <"$target_repo/.policy")"
assert_file_absent 'locally-owned component support file is not copied' "$target_repo/tools/check.sh"

home_repo="$tmp_root/home"
make_repo "$home_repo"
printf 'throw new Error("do not run the pinned tool");\n' >"$home_repo/tool.mjs"
printf 'throw new Error("do not run the starter");\n' >"$home_repo/shared-files.mjs"
printf 'first\n' >"$home_repo/button"
git -C "$home_repo" add .
git -C "$home_repo" commit -qm first
first="$(git -C "$home_repo" rev-parse HEAD)"
target_repo="$tmp_root/target-shared"
make_target "$target_repo" beta/two
cp "$home_repo/shared-files.mjs" "$target_repo/"
printf 'second\n' >"$home_repo/button"
printf 'new starter\n' >"$home_repo/shared-files.mjs"
git -C "$home_repo" commit -qam second
latest="$(git -C "$home_repo" rev-parse HEAD)"
org=https://github.com/melodic-software
list="$target_repo/shared-files.json"
cat >"$list" <<JSON
{
  "tool": {"repository":"$org/standards","commit":"$first","path":"tool.mjs"},
  "homes": [
    {"repository":"$org/tools","commit":"$first","paths":["button"],"to":"buttons"},
    {"repository":"$org/ci-workflows","commit":"$first","paths":["button"],"to":"actions"},
    {"repository":"$org/tools-other","commit":"$first","paths":["button"],"to":"other"},
    {"repository":"file://$home_repo","commit":"$first","paths":["button"],"to":"local"},
    {"repository":"$org/tools","commit":"$first","paths":["button"],"to":"reviewed","digest":"sha256:$(printf '%064d' 0)"}
  ]
}
JSON
mkdir "$target_repo/review"
cp "$list" "$target_repo/review/"
git -C "$target_repo" add .
git -C "$target_repo" commit -qm lists
update_shared() {
  GIT_ALLOW_PROTOCOL=file GIT_CONFIG_COUNT=3 \
    GIT_CONFIG_KEY_0="url.file://$home_repo.insteadOf" GIT_CONFIG_VALUE_0="$org/standards" \
    GIT_CONFIG_KEY_1="url.file://$home_repo.insteadOf" GIT_CONFIG_VALUE_1="$org/tools" \
    GIT_CONFIG_KEY_2="url.file://$home_repo.insteadOf" GIT_CONFIG_VALUE_2="$org/ci-workflows" \
    GITHUB_ENV="$tmp_root/sync-env" run_engine "$source_repo" update-shared-files --target beta/two --target-root "$target_repo"
}
touch "$tmp_root/sync-env"
out="$(update_shared 2>&1)"
assert_exit 'the update uses the trusted tool and leaves unknown repositories alone' 0 "$?"
assert_contains 'the update reports the changed manifest' "$out" 'shared-files.json'
assert_contains 'the update names the skipped entry' "$out" 'homes[3]'
assert_contains 'the update names the reviewed home that is behind' "$out" 'homes[4] in shared-files.json is behind its home'
assert_not_contains 'public logs omit target addresses' "$out" "$home_repo"
assert_eq 'only allowlisted entries move' "$latest $latest $latest $first $first $first" \
  "$(node -p 'const {tool, homes} = require(process.argv[1]); [tool,...homes].map(x => x.commit).join(" ")' "$list")"
assert_eq 'the starter moves with the tool' 'new starter' "$(<"$target_repo/shared-files.mjs")"
git -C "$target_repo" add -A
assert_eq 'the prepared tree includes both root files and no nested list' \
  $'shared-files.json\nshared-files.mjs' "$(git -C "$target_repo" diff --cached --name-only)"
sync_files="$(<"$tmp_root/sync-env")"
out="$(STANDARDS_SYNC_SHARED_FILES="${sync_files#STANDARDS_SYNC_SHARED_FILES=}" run_engine "$source_repo" mappings --target beta/two)"
assert_contains 'the pull request names the updated manifest' "$out" 'shared-files.json'
assert_contains 'the pull request names the updated starter' "$out" 'shared-files.mjs'

sed "s|$org/standards|file://$home_repo|" "$target_repo/review/shared-files.json" >"$list"
: >"$tmp_root/sync-env"
out="$(update_shared 2>&1)"
assert_exit 'a tool outside the allowlist does not stop the homes' 0 "$?"
assert_contains 'the update reports the skipped tool' "$out" 'skipped tool'
assert_eq 'the unapproved tool stays at its pinned commit' "$first" \
  "$(node -p 'require(process.argv[1]).tool.commit' "$list")"
assert_eq 'a manifest-only update reaches the pull request' 'STANDARDS_SYNC_SHARED_FILES=shared-files.json' "$(<"$tmp_root/sync-env")"
: >"$tmp_root/sync-env"
out="$(update_shared 2>&1)"
assert_exit 'a second update succeeds' 0 "$?"
assert_eq 'no change adds nothing to the pull request' '' "$(<"$tmp_root/sync-env")"

node -e 'const fs = require("node:fs"), [, list, first] = process.argv, value = JSON.parse(fs.readFileSync(list));
  Object.assign(value.homes[0], { commit: first, paths: ["no-such-file"] }); fs.writeFileSync(list, JSON.stringify(value));' "$list" "$first"
out="$(update_shared 2>&1)"
assert_exit 'a home that lost a path does not fail the sync' 0 "$?"
assert_contains 'the warning names the entry that did not move' "$out" 'did not update homes[0] in shared-files.json'
assert_not_contains 'the public log leaves out what the target lists' "$out" 'no-such-file'

before="$(<"$list")"
git -C "$target_repo" remote set-url origin https://github.com/alpha/one.git
out="$(update_shared 2>&1)"
assert_nonzero 'the update refuses the checkout of another repository' "$?"
assert_contains 'the refusal names the expected repository' "$out" "expected 'beta/two'"
assert_eq 'the refused checkout keeps its manifest' "$before" "$(<"$list")"
git -C "$target_repo" remote set-url origin https://github.com/beta/two.git

printf 'bad JSON\n' >"$list"
out="$(update_shared 2>&1)"
assert_exit 'a failed update does not fail the sync' 0 "$?"
assert_contains 'the update warns about the failing target' "$out" '::warning::beta/two'
assert_eq 'a failed update leaves the manifest alone' 'bad JSON' "$(<"$list")"
if ln -sf review/shared-files.json "$list" 2>/dev/null && [[ -L "$list" ]]; then
  out="$(update_shared 2>&1)"
  assert_exit 'a linked list does not stop the sync' 0 "$?"
  assert_contains 'the update reports a linked list' "$out" '::warning::beta/two'
  assert_eq 'the update never follows a link to a nested list' '' "$(git -C "$target_repo" diff --name-only -- review)"
fi

target_repo="$tmp_root/target-alpha"
make_target "$target_repo"
out="$(run_engine "$source_repo" apply --target alpha/one --target-root "$target_repo" 2>&1)"
rc=$?
assert_exit 'multi-file component applies in one operation' 0 "$rc"
assert_eq 'apply output is byte-exact' \
  'synced docs/guide/README.md -> docs/guide/README.md (100644)
synced policy.txt -> .policy (100644)
synced scripts/check.sh -> tools/check.sh (100755)
synced consumer.txt -> consumer.txt (100644)' \
  "$out"
assert_file_exists 'root destination copied' "$target_repo/.policy"
assert_file_exists 'nested destination copied' "$target_repo/tools/check.sh"
assert_file_exists 'dependent component copied' "$target_repo/consumer.txt"
if [[ "$(uname -s)" == Linux* ]]; then
  assert_eq 'executable source mode reproduced' 755 "$(stat -c '%a' "$target_repo/tools/check.sh")"
  assert_eq 'regular source mode reproduced' 644 "$(stat -c '%a' "$target_repo/.policy")"
else
  skip_case 'worktree executable-bit assertion requires a mode-preserving filesystem'
fi

target_repo="$tmp_root/target-preflight"
make_target "$target_repo"
printf 'untracked collision\n' >"$target_repo/consumer.txt"
out="$(run_engine "$source_repo" apply --target alpha/one --target-root "$target_repo" 2>&1)"
rc=$?
assert_nonzero 'untracked destination is rejected' "$rc"
assert_contains 'untracked rejection is explicit' "$out" 'refusing to overwrite untracked destination'
assert_file_absent 'failed preflight writes none of the earlier files' "$target_repo/.policy"
assert_file_absent 'failed preflight creates no earlier nested file' "$target_repo/tools/check.sh"

target_repo="$tmp_root/target-no-origin"
make_repo "$target_repo"
out="$(run_engine "$source_repo" apply --target alpha/one --target-root "$target_repo" 2>&1)"
rc=$?
assert_nonzero 'target without origin is rejected' "$rc"
assert_contains 'missing origin diagnostic names identity evidence' "$out" 'no readable origin remote'
assert_file_absent 'missing origin writes no destination' "$target_repo/.policy"

target_repo="$tmp_root/target-wrong-origin"
make_target "$target_repo" beta/two
out="$(run_engine "$source_repo" apply --target alpha/one --target-root "$target_repo" 2>&1)"
rc=$?
assert_nonzero 'mismatched target origin is rejected' "$rc"
assert_contains 'mismatched origin diagnostic names expected target' "$out" "expected 'alpha/one'"
assert_file_absent 'mismatched origin writes no destination' "$target_repo/.policy"

target_repo="$tmp_root/target-index-failure"
make_target "$target_repo"
mock_bin="$tmp_root/mock-git-bin"
mkdir -p "$mock_bin"
mock_git="$mock_bin/git"
cat >"$mock_git" <<'SH'
#!/usr/bin/env bash
has_ls_files=false
has_failed_root=false
for argument in "$@"; do
  [[ "$argument" == ls-files ]] && has_ls_files=true
  [[ "$argument" == "$FAIL_GIT_ROOT" ]] && has_failed_root=true
done
if [[ "$has_ls_files" == true && "$has_failed_root" == true ]]; then exit 78; fi
exec "$REAL_GIT" "$@"
SH
chmod +x "$mock_git"
failed_git_root="$(cd -- "$target_repo" && pwd -P)"
real_git="$(command -v git)"
out="$(
  REAL_GIT="$real_git" FAIL_GIT_ROOT="$failed_git_root" PATH="$mock_bin:$PATH" \
    "$engine" apply --source-root "$source_repo" --manifest manifest.yml \
    --target alpha/one --target-root "$target_repo" 2>&1
)"
rc=$?
assert_nonzero 'target index inspection failure is rejected' "$rc"
assert_contains 'index failure diagnostic is explicit' "$out" 'could not inspect Git index path'
assert_file_absent 'index inspection failure writes no destination' "$target_repo/.policy"

runtime_bin="$tmp_root/node-only-bin"
mkdir -p "$runtime_bin"
cat >"$runtime_bin/yq" <<'SH'
#!/usr/bin/env bash
exit 99
SH
chmod +x "$runtime_bin/yq"
runtime_engine_dir="$tmp_root/node-only-runtime/distribution"
mkdir -p "$runtime_engine_dir"
cp "$root/distribution/sync-manifest.sh" "$runtime_engine_dir/sync-manifest.sh"
cp "$root/distribution/sync-manifest.mjs" "$runtime_engine_dir/sync-manifest.mjs"
cp "$root/distribution/sync-manifest-git.mjs" "$runtime_engine_dir/sync-manifest-git.mjs"
cp "$root/distribution/sync-manifest-overrides.mjs" "$runtime_engine_dir/sync-manifest-overrides.mjs"
cp "$root/distribution/dest-paths-index.mjs" "$runtime_engine_dir/dest-paths-index.mjs"
cp "$root/distribution/sync-manifest-validate.mjs" "$runtime_engine_dir/sync-manifest-validate.mjs"
cp "$root/distribution/sync-manifest-yaml.mjs" "$runtime_engine_dir/sync-manifest-yaml.mjs"
mkdir -p "$runtime_engine_dir/../components/shared-files"
cp "$root/components/shared-files/fetch-shared-files.mjs" "$runtime_engine_dir/../components/shared-files/"
cp -R "$root/distribution/node_modules" "$runtime_engine_dir/node_modules"
runtime_engine="$runtime_engine_dir/sync-manifest.sh"
out="$(
  PATH="$runtime_bin:$PATH" bash "$runtime_engine" validate \
    --source-root "$source_repo" --manifest manifest.yml 2>&1
)"
validate_rc=$?
matrix_out="$(
  PATH="$runtime_bin:$PATH" bash "$runtime_engine" matrix \
    --source-root "$source_repo" --manifest manifest.yml --targets alpha/one 2>&1
)"
matrix_rc=$?
runtime_target="$tmp_root/node-only-target"
make_target "$runtime_target"
apply_out="$(
  PATH="$runtime_bin:$PATH" bash "$runtime_engine" apply \
    --source-root "$source_repo" --manifest manifest.yml \
    --target alpha/one --target-root "$runtime_target" 2>&1
)"
apply_rc=$?
assert_exit 'node-only production validate succeeds' 0 "$validate_rc"
assert_exit 'node-only production matrix succeeds' 0 "$matrix_rc"
assert_eq 'node-only matrix remains exact' \
  '{"include":[{"repo":"alpha/one","repo_owner":"alpha","repo_name":"one","automerge":true}]}' "$matrix_out"
assert_exit 'node-only production apply succeeds' 0 "$apply_rc"
assert_file_exists 'node-only production apply writes the managed destination' \
  "$runtime_target/.policy"
assert_not_contains 'node-only production path never invokes the yq shim' "$out$matrix_out$apply_out" '99'

for filter in 'unknown/repo' 'alpha/one,alpha/one' 'alpha/one,,beta/two' ',alpha/one'; do
  out="$(run_engine "$source_repo" matrix --targets "$filter" 2>&1)"
  rc=$?
  assert_nonzero "invalid target filter fails: $filter" "$rc"
done

bad="${manifest/version: 2/version: 1}"
invalid_case 'wrong version' "$bad" 'manifest version must be the integer 2'

bad="${manifest/version: 2/version: !!float 2}"
invalid_case 'explicitly tagged float version' "$bad" \
  'manifest version must be the integer 2' engine-only

bad="$manifest"$'\n''unexpected: true'
invalid_case 'unknown root key' "$bad" "manifest root contains unknown key 'unexpected'"

bad="${manifest/files:/unknown: true$'\n'    files:}"
invalid_case 'unknown component key' "$bad" "component 'base' contains unknown key 'unknown'"

bad="${manifest/$'      - base\n      - consumer'/$'      - base\n      - base\n      - consumer'}"
invalid_case 'duplicate managed component' "$bad" "managed components contains duplicate 'base'"

bad="${manifest/$'    files:\n      consumer.txt: consumer.txt'/'    files: {}'}"
invalid_case 'empty component files' "$bad" "component 'consumer' files must be a non-empty mapping"

bad="version: 2"$'\n'"version: 2"$'\n'"${manifest#*$'\n'}"
invalid_case 'duplicate YAML key' "$bad" 'duplicate mapping key' engine-only

bad="${manifest/policy.txt: .policy/policy\/..\/policy.txt: .policy}"
invalid_case 'unsafe traversal source' "$bad" 'unsafe source path' engine-only

bad="${manifest/consumer.txt: consumer.txt/consumer.txt: .policy}"
invalid_case 'destination ownership collision' "$bad" 'owned by both' engine-only

shared="${manifest/consumer.txt: consumer.txt/policy.txt: consumer-policy.txt}"
valid_case 'shared source across components' "$shared"

bad="${manifest/policy.txt: .policy/policy.txt: path}"
bad="${bad/consumer.txt: consumer.txt/consumer.txt: path\/child}"
invalid_case 'destination file before child collision' "$bad" 'file/directory conflict' engine-only

bad="${manifest/policy.txt: .policy/policy.txt: path\/child}"
bad="${bad/consumer.txt: consumer.txt/consumer.txt: path}"
invalid_case 'destination child before file collision' "$bad" 'file/directory conflict' engine-only

bad="${manifest/policy.txt: .policy/policy.txt: bad\"name}"
invalid_case 'destination outside portable path alphabet' "$bad" 'unsafe destination path' engine-only

bad_control="${manifest/policy.txt: .policy/policy.txt: \".policy\\u0000managed\\u0000consumer\"}"
invalid_case 'control-character mapping injection' "$bad_control" \
  'may not contain control characters' structural 'must match pattern'

control_source="$tmp_root/control-source"
control_target="$tmp_root/control-target"
make_source "$control_source" "$bad_control"
make_target "$control_target"
out="$(run_engine "$control_source" apply --target alpha/one --target-root "$control_target" 2>&1)"
rc=$?
assert_nonzero 'control-character mapping fails before target apply' "$rc"
assert_file_absent 'control-character mapping writes no root destination' "$control_target/.policy"
assert_file_absent 'control-character mapping writes no consumer destination' \
  "$control_target/consumer.txt"

bad="$(printf '%s\n' "$manifest" | sed 's|^  alpha/one:|  Alpha/one:|')"
invalid_case 'noncanonical uppercase target' "$bad" "invalid target repository 'Alpha/one'"

bad="$(printf '%s\n' "$manifest" |
  awk 'BEGIN { in_alpha = 0 }
       /^  alpha\/one:$/ { in_alpha = 1 }
       /^  beta\/two:$/ { in_alpha = 0 }
       !(in_alpha && $0 == "      - base") { print }')"
invalid_case 'missing target dependency' "$bad" "does not select required 'base'" engine-only

bad="$(printf '%s\n' "$manifest" |
  sed '/^  base:$/a\    requires:\n      - consumer')"
invalid_case 'dependency cycle' "$bad" 'dependency cycle' engine-only

bad="$(printf '%s\n' "$manifest" |
  sed '/^targets:$/i\  orphan:\n    files:\n      policy.txt: .orphan\n')"
invalid_case 'unreferenced component' "$bad" \
  "component 'orphan' is referenced by no target" engine-only

good="$(printf '%s\n' "$manifest" |
  sed '/^targets:$/i\  extra-dep:\n    files:\n      policy.txt: .extra-dep\n  helper:\n    files:\n      consumer.txt: .helper\n    requires:\n      - extra-dep\n' |
  sed '$a\      helper:\n        reason: Keeps its own helper.')"
valid_case 'dependency-closure reachability' "$good"

source_repo="$tmp_root/untracked-source"
make_source "$source_repo" "$manifest"
git -C "$source_repo" rm --cached policy.txt -q
git -C "$source_repo" commit -m 'untrack policy' -q
out="$(run_engine "$source_repo" validate 2>&1)"
rc=$?
assert_nonzero 'untracked source is rejected' "$rc"
assert_contains 'untracked source diagnostic identifies tracked-file contract' \
  "$out" 'exactly one tracked stage-0 file'

source_repo="$tmp_root/dirty-source"
make_source "$source_repo" "$manifest"
printf 'unreviewed worktree bytes\n' >"$source_repo/policy.txt"
out="$(run_engine "$source_repo" validate 2>&1)"
rc=$?
assert_nonzero 'dirty tracked source is rejected' "$rc"
assert_contains 'dirty source diagnostic identifies index mismatch' \
  "$out" 'worktree bytes differ from the indexed object'

manifest_symlink_source="$tmp_root/manifest-symlink-source"
make_source "$manifest_symlink_source" "$manifest"
mv "$manifest_symlink_source/manifest.yml" "$manifest_symlink_source/manifest.real.yml"
ln -s manifest.real.yml "$manifest_symlink_source/manifest.yml"
out="$(run_engine "$manifest_symlink_source" validate 2>&1)"
rc=$?
assert_nonzero 'manifest symlink is rejected before parsing' "$rc"
assert_contains 'manifest symlink diagnostic identifies worktree shape' \
  "$out" 'must exist as a non-symlink regular worktree file'

manifest_fifo_source="$tmp_root/manifest-fifo-source"
make_source "$manifest_fifo_source" "$manifest"
rm "$manifest_fifo_source/manifest.yml"
mkfifo "$manifest_fifo_source/manifest.yml"
out="$(run_engine "$manifest_fifo_source" validate 2>&1)"
rc=$?
assert_nonzero 'manifest FIFO is rejected before parsing' "$rc"
assert_contains 'manifest FIFO diagnostic identifies worktree shape' \
  "$out" 'must exist as a non-symlink regular worktree file'

nested_manifest="$(
  cat <<'YAML'
version: 2

components:
  base:
    files:
      pkg/dir-a/file-a.txt: out-a.txt
      pkg/dir-b/file-b.txt: out-b.txt
targets:
  alpha/one:
    managed:
      - base
YAML
)"
nested_source="$tmp_root/nested-prefix-source"
make_repo "$nested_source"
mkdir -p "$nested_source/pkg/dir-a" "$nested_source/pkg/dir-b"
printf 'a\n' >"$nested_source/pkg/dir-a/file-a.txt"
printf 'b\n' >"$nested_source/pkg/dir-b/file-b.txt"
printf '%s\n' "$nested_manifest" >"$nested_source/manifest.yml"
git -C "$nested_source" add pkg/dir-a/file-a.txt pkg/dir-b/file-b.txt manifest.yml
git -C "$nested_source" commit -m 'nested prefix fixture' -q
out="$(run_engine "$nested_source" validate 2>&1)"
rc=$?
assert_exit 'nested directory prefix sources validate under batched index reads' 0 "$rc"
assert_contains 'nested prefix validation reports catalog size' "$out" '1 components, 1 targets'
nested_target="$tmp_root/nested-prefix-target"
make_target "$nested_target"
out="$(run_engine "$nested_source" apply --target alpha/one --target-root "$nested_target" 2>&1)"
rc=$?
assert_exit 'nested prefix sources apply under batched destination index reads' 0 "$rc"
assert_file_exists 'nested prefix apply writes first destination' "$nested_target/out-a.txt"
assert_file_exists 'nested prefix apply writes second destination' "$nested_target/out-b.txt"

spawn_count_dir="$tmp_root/spawn-count"
mkdir -p "$spawn_count_dir/bin"
cat >"$spawn_count_dir/bin/git" <<'SH'
#!/usr/bin/env bash
REAL_GIT="${REAL_GIT:?}"
COUNT_DIR="${COUNT_DIR:?}"
for argument in "$@"; do
  case "$argument" in
  ls-files)
    echo $(( $(cat "$COUNT_DIR/ls-files" 2>/dev/null || echo 0) + 1 )) >"$COUNT_DIR/ls-files"
    ;;
  hash-object)
    echo $(( $(cat "$COUNT_DIR/hash-object" 2>/dev/null || echo 0) + 1 )) >"$COUNT_DIR/hash-object"
    ;;
  esac
done
exec "$REAL_GIT" "$@"
SH
chmod +x "$spawn_count_dir/bin/git"
: >"$spawn_count_dir/ls-files"
: >"$spawn_count_dir/hash-object"
out="$(
  COUNT_DIR="$spawn_count_dir" REAL_GIT="$real_git" \
    PATH="$spawn_count_dir/bin:$PATH" \
    "$engine" validate --source-root "$root" \
    --manifest distribution/sync-manifest.yml 2>&1
)"
rc=$?
assert_exit 'production validate succeeds under spawn-counting git shim' 0 "$rc"
assert_eq 'production validate batches tracked-source ls-files calls' '1' \
  "$(cat "$spawn_count_dir/ls-files")"
assert_eq 'production validate batches tracked-source hash-object calls' '1' \
  "$(cat "$spawn_count_dir/hash-object")"
expected_targets="$(yq -r '.targets | length' "$root/distribution/sync-manifest.yml")"
assert_contains 'production validate reports catalog size under spawn shim' "$out" "components, ${expected_targets} targets"

if ln -s policy.txt "$tmp_root/symlink-probe" 2>/dev/null; then
  rm "$tmp_root/symlink-probe"
  source_repo="$tmp_root/valid-source"
  target_repo="$tmp_root/target-symlink"
  make_target "$target_repo"
  mkdir -p "$target_repo/tools"
  ln -s ../escape "$target_repo/tools/check.sh"
  out="$(run_engine "$source_repo" apply --target alpha/one --target-root "$target_repo" 2>&1)"
  rc=$?
  assert_nonzero 'symlink destination is rejected' "$rc"
else
  skip_case 'symlink destination case unavailable on this platform'
fi

automerge_manifest="${manifest/'  alpha/one:'$'\n''    managed:'/'  alpha/one:'$'\n''    automerge: false'$'\n''    managed:'}"
automerge_dir="$tmp_root/automerge-source"
make_source "$automerge_dir" "$automerge_manifest"
schema_rc_for_yaml "$automerge_manifest" >/dev/null
assert_exit 'fixture-agreement: explicit automerge manifest accepted by schema' 0 "$?"
out="$(run_engine "$automerge_dir" matrix 2>&1)"
rc=$?
assert_exit 'manifest with an explicit automerge value validates' 0 "$rc"
assert_eq 'matrix emits the explicit false and the default-true for the other target' \
  '{"include":[{"repo":"alpha/one","repo_owner":"alpha","repo_name":"one","automerge":false},{"repo":"beta/two","repo_owner":"beta","repo_name":"two","automerge":true}]}' \
  "$out"

bad="${manifest/'  alpha/one:'$'\n''    managed:'/'  alpha/one:'$'\n''    automerge: yes-please'$'\n''    managed:'}"
invalid_case 'non-boolean automerge value' "$bad" \
  "target 'alpha/one' automerge must be a boolean" structural automerge

bad="${manifest/'  alpha/one:'$'\n''    managed:'/'  alpha/one:'$'\n''    automerge: False'$'\n''    managed:'}"
invalid_case 'automerge boolean must be spelled true or false' "$bad" \
  "target 'alpha/one' automerge must be the literal true or false" engine-only

bad="${manifest/'  alpha/one:'$'\n''    managed:'/'  alpha/one:'$'\n''    unknown: true'$'\n''    managed:'}"
invalid_case 'unknown target key' "$bad" "target 'alpha/one' contains unknown key 'unknown'"

component_block='  consumer:'$'\n''    files:'$'\n''      consumer.txt: consumer.txt'$'\n''    requires:'$'\n''      - base'
requires_block='    requires:'$'\n''      - base'
owned_block='    locally-owned:'$'\n''      base:'$'\n''        reason: Keeps its own policy.'
target_block='  beta/two:'$'\n''    managed:'$'\n''      - consumer'$'\n'"$owned_block"

bad="${manifest/"$component_block"/'  consumer: "oops"'}"
invalid_case 'component is a scalar string' "$bad" "component 'consumer' must be a mapping"

bad="${manifest/"$component_block"/'  consumer:'$'\n''    - one'$'\n''    - two'}"
invalid_case 'component is a sequence' "$bad" "component 'consumer' must be a mapping"

bad="${manifest/"$component_block"/'  consumer: {}'}"
invalid_case 'component is an empty mapping' "$bad" "component 'consumer' is missing required key 'files'"

bad="${manifest/'    files:'$'\n''      consumer.txt: consumer.txt'/'    files: "oops"'}"
invalid_case 'component files is a scalar string' "$bad" \
  "component 'consumer' files must be a non-empty mapping"

bad="${manifest/'    files:'$'\n''      consumer.txt: consumer.txt'/'    files:'$'\n''      - a'$'\n''      - b'}"
invalid_case 'component files is a sequence' "$bad" \
  "component 'consumer' files must be a non-empty mapping"

bad="${manifest/consumer.txt: consumer.txt/consumer.txt: 42}"
invalid_case 'component file destination is not a string' "$bad" \
  "component 'consumer' file sources and destinations must be strings"

bad="${manifest/"$requires_block"/'    requires: "oops"'}"
invalid_case 'component requires is a scalar string' "$bad" \
  "component 'consumer' requires must be a non-empty sequence"

bad="${manifest/"$requires_block"/'    requires:'$'\n''      key: value'}"
invalid_case 'component requires is a mapping' "$bad" \
  "component 'consumer' requires must be a non-empty sequence"

bad="${manifest/"$requires_block"/'    requires:'$'\n''      - 42'}"
invalid_case 'component dependency is not a string' "$bad" \
  "component 'consumer' dependencies must be strings"

bad="${manifest/"$target_block"/'  beta/two: "oops"'}"
invalid_case 'target is a scalar string' "$bad" "target 'beta/two' must be a mapping"

bad="${manifest/"$target_block"/'  beta/two:'$'\n''    - one'}"
invalid_case 'target is a sequence' "$bad" "target 'beta/two' must be a mapping"

bad="${manifest/"$target_block"/'  beta/two: {}'}"
invalid_case 'target without any component' "$bad" \
  "target 'beta/two' manages no component" engine-only

marked_base='  base:'$'\n''    every-target: true'
good="${bad/'  base:'/"$marked_base"}"
good="${good/'      - base'$'\n''      - consumer'/'      - consumer'}"
valid_case 'target without entries gets the every-target component' "$good"

bad="${manifest/'  base:'/"$marked_base"}"
invalid_case 'every-target component listed in managed' "$bad" \
  "target 'alpha/one' lists 'base' in managed, but every target gets it" engine-only

bad="${manifest/'  base:'/"${marked_base/true/false}"}"
invalid_case 'every-target mark is not true' "$bad" \
  "component 'base' every-target must be the literal true when present"

bad="${manifest/'    managed:'$'\n''      - consumer'/'    managed: "oops"'}"
invalid_case 'target managed is a scalar string' "$bad" \
  "target 'beta/two' managed must be a non-empty sequence"

bad="${manifest/'    managed:'$'\n''      - consumer'/'    managed:'$'\n''      - 42'}"
invalid_case 'target managed entry is not a string' "$bad" \
  "target 'beta/two' managed entries must be strings"

bad="${manifest/"$owned_block"/'    locally-owned: "oops"'}"
invalid_case 'target locally-owned is a scalar string' "$bad" \
  "target 'beta/two' locally-owned must be a non-empty mapping when present"

bad="${manifest/"$owned_block"/'    locally-owned:'$'\n''      42:'$'\n''        reason: Keeps its own policy.'}"
invalid_case 'target locally-owned component is not a string' "$bad" \
  "target 'beta/two' locally-owned components must be strings" engine-only

bad="${manifest/"$owned_block"/'    locally-owned:'$'\n''      - base'}"
invalid_case 'target locally-owned is a list without reasons' "$bad" \
  "target 'beta/two' locally-owned must be a non-empty mapping when present"

bad="${manifest/"$owned_block"/'    locally-owned:'$'\n''      base:'}"
invalid_case 'target locally-owned component has no value' "$bad" \
  "target 'beta/two' locally-owned component 'base' must be a mapping"

bad="${manifest/"$owned_block"/'    locally-owned:'$'\n''      base: {}'}"
invalid_case 'target locally-owned component has no reason' "$bad" \
  "target 'beta/two' locally-owned component 'base' is missing required key 'reason'"

for empty_reason in '""' '" "' 'null' '42'; do
  bad="${manifest/'reason: Keeps its own policy.'/"reason: $empty_reason"}"
  invalid_case "target locally-owned reason is $empty_reason" "$bad" \
    "target 'beta/two' locally-owned component 'base' needs a reason in words"
done

absent_optional_dir="$tmp_root/absent-optional-keys"
make_source "$absent_optional_dir" "$manifest"
out="$(run_engine "$absent_optional_dir" validate 2>&1)"
rc=$?
assert_exit 'component without requires validates' 0 "$rc"
assert_not_contains 'absent requires is never reported as an empty sequence' \
  "$out" 'requires must be a non-empty sequence'
assert_not_contains 'absent locally-owned is never reported as an empty sequence' \
  "$out" 'locally-owned must be a non-empty mapping'

bad="${manifest/policy.txt: .policy/policy.txt: \"\"}"
invalid_case 'file destination is the empty string' "$bad" \
  "component 'base' has unsafe destination path ''"

bad="${manifest/policy.txt: .policy/\"\": .policy}"
invalid_case 'file source is the empty string' "$bad" \
  "component 'base' has unsafe source path ''" structural 'must match pattern'

bad="${manifest/'components:'$'\n''  base:'/'components:'$'\n''  "":'$'\n''    files:'$'\n''      consumer.txt: consumer.txt'$'\n''  base:'}"
invalid_case 'component name is the empty string' "$bad" \
  'component names contains an empty element'

bad="${manifest/"$requires_block"/'    requires:'$'\n''      - ""'}"
invalid_case 'component dependency is the empty string' "$bad" \
  "component 'consumer' dependencies contains an empty element"

bad="${manifest/'targets:'$'\n''  alpha/one:'/'targets:'$'\n''  "":'$'\n''    managed:'$'\n''      - base'$'\n''  alpha/one:'}"
invalid_case 'target name is the empty string' "$bad" \
  'target names contains an empty element'

bad="${manifest/'    managed:'$'\n''      - consumer'/'    managed:'$'\n''      - ""'}"
invalid_case 'target managed entry is the empty string' "$bad" \
  "target 'beta/two' managed components contains an empty element"

bad="${manifest/"$owned_block"/'    locally-owned:'$'\n''      "":'$'\n''        reason: Keeps its own policy.'}"
invalid_case 'target locally-owned component is the empty string' "$bad" \
  "target 'beta/two' locally-owned components contains an empty element"

bad="${manifest/"$requires_block"/'    "x\nctag\t\tboom": 1'}"
invalid_case 'component key forges a row with an empty record name' "$bad" \
  "component 'consumer' keys may not contain control characters"

bad="${manifest/"$owned_block"/'    "y\nttag\t\tboom": 1'}"
invalid_case 'target key forges a row with an empty record name' "$bad" \
  "target 'beta/two' keys may not contain control characters"

bad="${manifest/"$requires_block"/'    "x\nctag\tconsumer\tboom": 1'}"
invalid_case 'component key forges a row naming a real record' "$bad" \
  "component 'consumer' keys may not contain control characters"

bad="${manifest/"$owned_block"/'    "y\nttag\tbeta/two\tboom": 1'}"
invalid_case 'target key forges a row naming a real record' "$bad" \
  "target 'beta/two' keys may not contain control characters"

bad="${manifest/"$requires_block"/'    7: 1'}"
invalid_case 'component key is an integer' "$bad" \
  "component 'consumer' keys must be strings"

bad="${manifest/"$owned_block"/'    true: 1'}"
invalid_case 'target key is a boolean' "$bad" \
  "target 'beta/two' keys must be strings"

bad="${manifest/"$requires_block"/'    1.5: 1'}"
invalid_case 'component key is a float' "$bad" \
  "component 'consumer' keys must be strings"

bad="${manifest/"$owned_block"/'    null: 1'}"
invalid_case 'target key is null' "$bad" \
  "target 'beta/two' keys must be strings"

bad="${manifest/"$requires_block"/'    ? [a, b]'$'\n''    : 1'}"
invalid_case 'component key is a sequence' "$bad" \
  "component 'consumer' keys must be strings"

bad="${manifest/"$owned_block"/'    ? {p: q}'$'\n''    : 1'}"
invalid_case 'target key is a mapping' "$bad" \
  "target 'beta/two' keys must be strings"

bad="${manifest/"$requires_block"/'    <<: &defaults'$'\n''      extra: true'}"
invalid_case 'component merge key is not supported' "$bad" \
  "component 'consumer' merge keys are not supported" engine-only

bad="${manifest/"$owned_block"/'    <<: &defaults'$'\n''      extra: true'}"
invalid_case 'target merge key is not supported' "$bad" \
  "target 'beta/two' merge keys are not supported" engine-only

bad="${manifest/"$requires_block"/'    "x\nplain": 1'}"
invalid_case 'component key with a bare newline' "$bad" \
  "component 'consumer' keys may not contain control characters"

bad="${manifest/"$component_block"/'  consumer: !!map "oops"'}"
invalid_case 'component is a scalar with an explicit map tag' "$bad" \
  "component 'consumer' must be a mapping"

bad="${manifest/"$target_block"/'  beta/two: !!map "oops"'}"
invalid_case 'target is a scalar with an explicit map tag' "$bad" \
  "target 'beta/two' must be a mapping"

bad="${manifest/'    files:'$'\n''      consumer.txt: consumer.txt'/'    files: !!map "oops"'}"
invalid_case 'component files is a scalar with an explicit map tag' "$bad" \
  "component 'consumer' files must be a non-empty mapping"

bad="${manifest/"$requires_block"/'    requires: !!seq "oops"'}"
invalid_case 'component requires is a scalar with an explicit seq tag' "$bad" \
  "component 'consumer' requires must be a non-empty sequence"

bad="${manifest/'    managed:'$'\n''      - consumer'/'    managed: !!seq "oops"'}"
invalid_case 'target managed is a scalar with an explicit seq tag' "$bad" \
  "target 'beta/two' managed must be a non-empty sequence"

retired_source="$tmp_root/retired-source"
make_source "$retired_source" "$(valid_manifest)"
delivered_v1="$(printf 'old v1\n' | git -C "$retired_source" hash-object --stdin)"
delivered_v2="$(printf 'old v2\n' | git -C "$retired_source" hash-object --stdin)"
commit_retired_index() {
  mkdir -p "$retired_source/distribution"
  jq -n --arg path "$1" --arg v1 "$delivered_v1" --arg v2 "$delivered_v2" '{
    schemaVersion: 1,
    targets: {},
    retired: { "alpha/one": { ($path): "gone.txt" } },
    retiredVersions: { "gone.txt": [$v1, $v2] }
  }' >"$retired_source/distribution/dest-paths.json"
  git -C "$retired_source" add distribution
  git -C "$retired_source" commit -qm "retire $1"
}
commit_retired_index legacy/gone.txt

assert_eq 'retired-paths lists what the sync no longer sends' 'legacy/gone.txt' \
  "$(run_engine "$retired_source" retired-paths --target alpha/one 2>&1)"
assert_eq 'retired-paths is empty for another target' '' \
  "$(run_engine "$retired_source" retired-paths --target beta/two 2>&1)"
out="$(run_engine "$retired_source" retired-paths --target unknown/repo 2>&1)"
assert_exit 'retired-paths unknown target is a successful no-op' 0 "$?"
assert_eq 'retired-paths unknown target emits no paths' '' "$out"

target_with_leftover() {
  target_repo="$tmp_root/target-$1"
  make_target "$target_repo"
  mkdir -p "$target_repo/legacy"
  printf '%s\n' "$2" >"$target_repo/legacy/gone.txt"
}

for version in 'old v1' 'old v2'; do
  target_with_leftover "retired-${version##* }" "$version"
  git -C "$target_repo" add legacy
  git -C "$target_repo" commit -qm copy
  : >"$tmp_root/removed-env"
  out="$(GITHUB_ENV="$tmp_root/removed-env" run_engine "$retired_source" apply \
    --target alpha/one --target-root "$target_repo" 2>&1)"
  assert_exit "apply removes the retired copy ($version)" 0 "$?"
  assert_contains "the log names the removed copy ($version)" "$out" 'removed retired copy legacy/gone.txt'
  assert_file_absent "an unchanged retired copy is gone ($version)" "$target_repo/legacy/gone.txt"
done
out="$(STANDARDS_SYNC_REMOVED_COPIES="$(sed 's/^[^=]*=//' "$tmp_root/removed-env")" \
  run_engine "$retired_source" mappings --target alpha/one)"
assert_contains 'the pull request names the removed copy' "$out" '- `legacy/gone.txt`'

target_with_leftover retired-changed 'their own rule'
git -C "$target_repo" add legacy
git -C "$target_repo" commit -qm own
: >"$tmp_root/kept-env"
out="$(GITHUB_ENV="$tmp_root/kept-env" GITHUB_STEP_SUMMARY="$tmp_root/kept-summary" \
  run_engine "$retired_source" apply --target alpha/one --target-root "$target_repo" 2>&1)"
assert_exit 'apply succeeds beside a changed copy' 0 "$?"
assert_contains 'the log says why a changed copy stays' "$out" \
  'kept legacy/gone.txt: this repository changed it'
assert_file_exists 'a file that the repository made its own stays' "$target_repo/legacy/gone.txt"
assert_contains 'the run summary names the changed copy' "$(<"$tmp_root/kept-summary")" '- `legacy/gone.txt`'
assert_not_contains 'the run summary does not name the repository' "$(<"$tmp_root/kept-summary")" 'alpha/one'
out="$(STANDARDS_SYNC_KEPT_COPIES="$(sed 's/^[^=]*=//' "$tmp_root/kept-env")" \
  run_engine "$retired_source" mappings --target alpha/one)"
assert_contains 'the pull request names the changed copy' "$out" 'kept because the target repository changed them:'
assert_contains 'the pull request gives its path' "$out" '- `legacy/gone.txt`'

target_with_leftover retired-untracked 'old v2'
run_engine "$retired_source" apply --target alpha/one --target-root "$target_repo" >/dev/null 2>&1
assert_exit 'apply succeeds beside an untracked file' 0 "$?"
assert_file_exists 'an untracked file at a retired path stays' "$target_repo/legacy/gone.txt"

for unsafe in .policy/old ../gone.txt; do
  commit_retired_index "$unsafe"
  target_repo="$tmp_root/target-unsafe-${unsafe##*/}"
  make_target "$target_repo"
  out="$(run_engine "$retired_source" apply --target alpha/one --target-root "$target_repo" 2>&1)"
  assert_nonzero "retired path $unsafe is refused" "$?"
  assert_contains "the refusal names $unsafe" "$out" "retired path '$unsafe'"
  assert_file_absent "the refusal of $unsafe comes before any write" "$target_repo/.policy"
done

option_case() {
  local needle="$1" output status
  shift
  output="$(run_engine "$source_repo" "$@" 2>&1)"
  status=$?
  assert_exit "options rejected: $*" 1 "$status"
  assert_eq "options diagnostic: $*" "error: $needle" "$output"
}
option_case 'validate does not accept --targets, --target, or --target-root' validate --target alpha/one
option_case 'plan does not accept --target or --target-root' plan --target-root "$target_repo"
option_case 'mappings does not accept --targets or --target-root' mappings --targets alpha/one
option_case 'retired-paths requires --target OWNER/REPO' retired-paths
option_case 'apply does not accept --targets' apply --targets alpha/one
option_case 'apply requires --target OWNER/REPO' apply --target-root "$target_repo"
option_case 'apply requires --target-root DIR' apply --target alpha/one
option_case "unknown manifest target 'no/such'" mappings --target no/such

node "$root/distribution/control-char-equivalence.mjs" ||
  {
    echo 'control-character equivalence test failed' >&2
    exit 1
  }

[[ $FAILED -eq 0 ]] || exit 1
