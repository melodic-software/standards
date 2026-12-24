#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TEST_TMPDIR"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

script="$root/components/cloud-environment/setup.sh"
readme="$root/components/cloud-environment/README.md"
script_text="$(cat "$script")"
readme_text="$(cat "$readme")"

setup_value() {
  sed -n "s/^$1='\(${2:-.*}\)'\$/\1/p" "$script" | head -n 1
}

declared() {
  decl="$(setup_value "$1" "$2")"
  if [[ -n "$decl" ]]; then
    pass "$3"
  else
    fail "$3" "no $1='$4' assignment found"
  fi
}

bash -n "$script" 2>/dev/null
rc=$?
assert_exit 'setup.sh parses (bash -n)' 0 "$rc"

assert_eq 'setup.sh ends with exit 0 (cache-build contract)' 'exit 0' "$(tail -n 1 "$script")"

wait_ln="$(grep -n '^wait$' "$script" | head -n 1 | cut -d: -f1)"
stamp_ln="$(grep -n '>"[$]STAMP"' "$script" | head -n 1 | cut -d: -f1)"
if [[ -n "$wait_ln" && -n "$stamp_ln" && "$stamp_ln" -gt "$wait_ln" ]]; then
  pass 'completion stamp is written only after the wait barrier'
else
  fail 'completion stamp is written only after the wait barrier' \
    "wait at line '${wait_ln:-none}', stamp write at line '${stamp_ln:-none}'"
fi

node_pin_repo="$(tr -d '[:space:]' <"$root/.node-version")"
declared NODE_FALLBACK_VERSION '[0-9][0-9.]*' \
  "setup.sh declares a Node fallback pin (NODE_FALLBACK_VERSION='<version>')" '<version>'
assert_eq 'setup.sh Node fallback pin matches the repo .node-version' \
  "$node_pin_repo" "$decl"

grep -q 'git rev-parse --show-toplevel' "$script"
rc=$?
assert_exit 'setup.sh resolves the repo root explicitly (git rev-parse)' 0 "$rc"

grep -q '>"\$STAMP_FALLBACK"' "$script"
rc=$?
assert_exit 'setup.sh falls back when the primary stamp write fails' 0 "$rc"

assert_not_contains 'setup.sh does not install Claude plugins' "$script_text" 'claude plugin'
assert_not_contains 'setup.sh does not write Claude settings.json' "$script_text" 'settings.json'
assert_not_contains 'setup.sh does not invoke repo .claude/cloud-bootstrap.sh' "$script_text" 'cloud-bootstrap.sh'
assert_not_contains 'setup.sh does not register rendered-views-sync hooks' "$script_text" 'rendered-views-sync'

declared STAMP '.*' 'setup.sh declares a stamp path' '...'
assert_contains 'README documents the stamp path the script writes' \
  "$readme_text" "$decl"

grep -q 'apt-get install -y gh' "$script"
rc=$?
assert_exit 'setup.sh does not install gh from the Ubuntu archive' 1 "$rc"

declared GH_VERSION '[0-9][0-9.]*' "setup.sh declares a gh pin (GH_VERSION='<version>')" '<version>'
gh_pin="$decl"

declared GH_SHA256 '[0-9a-f]\{64\}' 'setup.sh declares a 64-hex gh asset checksum (GH_SHA256)' '<64 hex chars>'

assert_contains 'setup.sh fetches gh from the pinned upstream release asset' \
  "$script_text" 'https://github.com/cli/cli/releases/download/v${GH_VERSION}/'
assert_contains 'setup.sh verifies the gh asset before installing it' \
  "$script_text" 'sha256sum --check --strict'
assert_contains 'README documents the gh version the script installs' \
  "$readme_text" "$gh_pin"

declared SHFMT_VERSION '[0-9][0-9.]*' "setup.sh declares a shfmt pin (SHFMT_VERSION='<version>')" '<version>'
shfmt_pin="$decl"
declared SHFMT_SHA256 '[0-9a-f]\{64\}' 'setup.sh declares a 64-hex shfmt asset checksum (SHFMT_SHA256)' '<64 hex chars>'
assert_contains 'setup.sh fetches shfmt from the pinned upstream release asset' \
  "$script_text" 'https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/'
assert_contains 'setup.sh verifies the shfmt asset before installing it' \
  "$script_text" 'printf '"'"'%s  %s\n'"'"' "$SHFMT_SHA256" "$SHFMT_ASSET"'
assert_contains 'README documents the shfmt version the script installs' \
  "$readme_text" "$shfmt_pin"
assert_contains 'README bootstrap URL matches the component path' \
  "$readme_text" \
  'raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/setup.sh'

# shellcheck source=/dev/null # following setup.sh marks the test bodies below unreachable (SC2317)
MELODIC_SETUP_LIBONLY=1 source "$script"

vault_exec_rel='components/cloud-environment/vault-exec'
vault_exec_src="$root/$vault_exec_rel"
assert_eq 'setup.sh fetches vault-exec from its published path' \
  "https://raw.githubusercontent.com/melodic-software/standards/main/$vault_exec_rel" \
  "$(setup_value VAULT_EXEC_URL)"
vault_marker="$(setup_value VAULT_EXEC_MARKER)"
grep -qxF "$vault_marker" "$vault_exec_src"
rc=$?
assert_exit 'vault-exec carries the marker setup.sh installs by' 0 "$rc"
assert_contains 'setup.sh installs vault-exec under the user home' \
  "$script_text" 'vault_exec_dest="$HOME/.local/bin/vault-exec"'
assert_contains 'README documents the vault-exec install path' \
  "$readme_text" 'to `~/.local/bin/vault-exec`'

ve_tmp="$(mktemp -d "$TEST_TMPDIR/ve_tmp.XXXXXX")" || exit 2
ve_dest="$ve_tmp/home/.local/bin/vault-exec"
install_vault_exec "$vault_exec_src" "$ve_dest"
rc=$?
assert_exit 'vault-exec installs into a missing ~/.local/bin' 0 "$rc"
cmp -s "$vault_exec_src" "$ve_dest"
rc=$?
assert_exit 'the installed vault-exec is the component file' 0 "$rc"
if [[ -n "$(find "$ve_dest" -perm 0755 2>/dev/null)" ]]; then
  pass 'the installed vault-exec has mode 0755'
else
  fail 'the installed vault-exec has mode 0755' "$(ls -l "$ve_dest")"
fi
printf '%s\n%s\n' '#!/bin/bash' "$vault_marker" >"$ve_dest"
install_vault_exec "$vault_exec_src" "$ve_dest"
rc=$?
assert_exit 'an older copy of ours is replaced' 0 "$rc"
cmp -s "$vault_exec_src" "$ve_dest"
rc=$?
assert_exit 'the replaced copy is the component file' 0 "$rc"
printf '%s\n' '#!/bin/bash' 'echo someone else' >"$ve_dest"
cp "$ve_dest" "$ve_tmp/foreign"
install_vault_exec "$vault_exec_src" "$ve_dest"
rc=$?
assert_nonzero 'a vault-exec without the marker is not replaced' "$rc"
cmp -s "$ve_dest" "$ve_tmp/foreign"
rc=$?
assert_exit 'the foreign vault-exec is left byte-identical' 0 "$rc"
printf '%s\n' '<html>not found</html>' >"$ve_tmp/fetched"
install_vault_exec "$ve_tmp/fetched" "$ve_tmp/fresh/vault-exec"
rc=$?
assert_nonzero 'a fetched file without the marker is refused' "$rc"
assert_file_absent 'a refused fetch installs nothing' "$ve_tmp/fresh/vault-exec"
rm -rf "$ve_tmp"

pp_rel='components/cloud-environment/pages-publish'
pp_src="$root/$pp_rel"
assert_eq 'setup.sh fetches pages-publish from its published path' \
  "https://raw.githubusercontent.com/melodic-software/standards/main/$pp_rel" \
  "$(setup_value PAGES_PUBLISH_URL)"
pp_marker="$(setup_value PAGES_PUBLISH_MARKER)"
grep -qxF "$pp_marker" "$pp_src"
rc=$?
assert_exit 'pages-publish carries the marker setup.sh installs by' 0 "$rc"
assert_contains 'setup.sh installs pages-publish under the user home' \
  "$script_text" 'pages_publish_dest="$HOME/.local/bin/pages-publish"'
assert_contains 'setup.sh names a foreign pages-publish in its WARN' \
  "$script_text" 'WARN pages-publish: $pages_publish_dest is not ours; left untouched'

pp_tmp="$(mktemp -d "$TEST_TMPDIR/pp_tmp.XXXXXX")" || exit 2
pp_dest="$pp_tmp/home/.local/bin/pages-publish"
install_pages_publish "$pp_src" "$pp_dest"
rc=$?
assert_exit 'pages-publish installs into a missing ~/.local/bin' 0 "$rc"
cmp -s "$pp_src" "$pp_dest"
rc=$?
assert_exit 'the installed pages-publish is the component file' 0 "$rc"
printf '%s\n' '#!/bin/bash' 'echo someone else' >"$pp_dest"
cp "$pp_dest" "$pp_tmp/foreign"
install_pages_publish "$pp_src" "$pp_dest"
rc=$?
assert_exit 'a pages-publish without the marker is refused as not ours (2)' 2 "$rc"
cmp -s "$pp_dest" "$pp_tmp/foreign"
rc=$?
assert_exit 'the foreign pages-publish is left byte-identical' 0 "$rc"
install_pages_publish "$vault_exec_src" "$pp_tmp/fresh/pages-publish"
rc=$?
assert_exit 'a fetched file with the wrong marker is refused (1)' 1 "$rc"
assert_file_absent 'a refused fetch installs no pages-publish' "$pp_tmp/fresh/pages-publish"
rm -rf "$pp_tmp"

ri_tmp="$(mktemp -d)" || exit 2
LOG="$ri_tmp/setup.log"
: >"$LOG"
log_retired_inputs
assert_eq 'no retired input set logs nothing' '' "$(cat "$LOG")"
PAGES_PUBLISH_PRIVATE_ENDPOINT='pp-secret-value' log_retired_inputs
ri_log="$(cat "$LOG")"
assert_contains 'a set PAGES_PUBLISH_* names its replacement' "$ri_log" \
  'PAGES_PUBLISH_PRIVATE_ENDPOINT is set but ignored; pages-publish reads its config from Key Vault secret pages-publish-config'
assert_eq 'one line per set retired input' 1 "$(wc -l <"$LOG" | tr -d ' ')"
assert_not_contains 'the log never echoes a retired value' "$ri_log" 'secret-value'
assert_contains 'setup.sh logs retired inputs after the start line' "$script_text" \
  $'log "start version=$SCRIPT_VERSION"\nlog_retired_inputs'
rm -rf "$ri_tmp"

ext_tmp="$(mktemp -d "$TEST_TMPDIR/ext_tmp.XXXXXX")" || exit 2
printf '#!/usr/bin/env bash\necho ok\n' >"$ext_tmp/sample-bin"
ext_sha="$(sha256sum "$ext_tmp/sample-bin" | awk '{print $1}')"
install_pinned_gh_extension_file 'github/gh-sample' '1.2.3' "$ext_tmp/sample-bin" "$ext_sha" "$ext_tmp/extensions"
rc=$?
assert_exit 'install_pinned_gh_extension_file installs a verified binary and manifest' 0 "$rc"
cmp -s "$ext_tmp/sample-bin" "$ext_tmp/extensions/gh-sample/gh-sample"
rc=$?
assert_exit 'the installed gh extension binary matches the verified source' 0 "$rc"
assert_eq 'the installed gh extension manifest records owner, tag, and pinned status' \
  $'owner: github\nname: gh-sample\nhost: github.com\ntag: v1.2.3\nispinned: true\npath: '"$ext_tmp/extensions/gh-sample/gh-sample" \
  "$(cat "$ext_tmp/extensions/gh-sample/manifest.yml")"
printf '#!/usr/bin/env bash\necho ok-v2\n' >"$ext_tmp/sample-bin-v2"
ext_sha_v2="$(sha256sum "$ext_tmp/sample-bin-v2" | awk '{print $1}')"
install_pinned_gh_extension_file 'github/gh-sample' '1.2.4' "$ext_tmp/sample-bin-v2" "$ext_sha_v2" "$ext_tmp/extensions"
rc=$?
assert_exit 'install_pinned_gh_extension_file atomically upgrades an existing extension' 0 "$rc"
cmp -s "$ext_tmp/sample-bin-v2" "$ext_tmp/extensions/gh-sample/gh-sample"
rc=$?
assert_exit 'upgraded gh extension binary matches new verified source' 0 "$rc"
assert_eq 'upgraded gh extension manifest records the new tag atomically' \
  $'owner: github\nname: gh-sample\nhost: github.com\ntag: v1.2.4\nispinned: true\npath: '"$ext_tmp/extensions/gh-sample/gh-sample" \
  "$(cat "$ext_tmp/extensions/gh-sample/manifest.yml")"
assert_eq 'atomic extension install leaves no staging or backup directories' '' \
  "$(find "$ext_tmp/extensions" -maxdepth 1 -name '.gh-sample.*')"
install_pinned_gh_extension_file 'github/gh-bad' '1.0.0' "$ext_tmp/sample-bin" \
  '0000000000000000000000000000000000000000000000000000000000000000' "$ext_tmp/extensions"
rc=$?
assert_nonzero 'install_pinned_gh_extension_file refuses a checksum mismatch' "$rc"
assert_file_absent 'a checksum mismatch installs no extension binary' "$ext_tmp/extensions/gh-bad/gh-bad"
install_pinned_gh_extension_file 'bad-repo' '1.0.0' "$ext_tmp/sample-bin" "$ext_sha" "$ext_tmp/extensions"
rc=$?
assert_exit 'install_pinned_gh_extension_file refuses malformed repo names (2)' 2 "$rc"
for ext_pin in 'github/gh-stack' 'github/gh-actions-lock' 'github/gh-pr-artifact'; do
  assert_contains "setup.sh pins $ext_pin" "$script_text" "$ext_pin|"
  assert_contains "README documents $ext_pin" "$readme_text" "$ext_pin"
done
rm -rf "$ext_tmp"

hook_tmp="$(mktemp -d "$TEST_TMPDIR/hook_tmp.XXXXXX")" || exit 2
LOG="$hook_tmp/setup.log"
cat >"$hook_tmp/action.yml" <<'YAML'
name: Sample
inputs:
  sha256:
    description: >-
      Change together with `version`.
    default: abc123
  version:
    description: Exact version.
    default: '1.2.3'
runs:
  steps:
    - name: Install sample
      env:
        URL: https://example.test/v${{ inputs.version }}/sample_${{ inputs.version }}_${{ runner.os == 'Windows' && 'windows_x64.zip' || 'linux_x64.tar.gz' }}
        ARCHIVE_MEMBER: sample-v${{ inputs.version }}/sample
YAML
assert_eq 'a tool version is the default of the CI action input' '1.2.3' "$(action_default "$hook_tmp/action.yml" version)"
assert_eq 'a tool checksum is the default of the CI action input' 'abc123' "$(action_default "$hook_tmp/action.yml" sha256)"
assert_eq 'an input the CI action does not declare has no default' '' "$(action_default "$hook_tmp/action.yml" missing)"
assert_eq 'the asset URL is the Linux URL of the CI action' \
  'https://example.test/v1.2.3/sample_1.2.3_linux_x64.tar.gz' "$(linux_install_env "$hook_tmp/action.yml" URL 1.2.3)"
assert_eq 'the archive member is the one the CI action extracts' \
  'sample-v1.2.3/sample' "$(linux_install_env "$hook_tmp/action.yml" ARCHIVE_MEMBER 1.2.3)"
printf 'const PINNED_SAMPLE_VERSION = "4.5.6";\n' >"$hook_tmp/sample.mjs"
assert_eq 'a version constant of a CI adapter is read' '4.5.6' "$(quoted_pin "$hook_tmp/sample.mjs" PINNED_SAMPLE_VERSION)"
read -ra npm_packages <<<"$(sed -n 's/^NPM_HOOK_PACKAGES=(\(.*\))$/\1/p' "$script")"
assert_contains 'setup.sh installs lefthook itself' " ${npm_packages[*]} " ' lefthook '
for package in "${npm_packages[@]}"; do
  assert_eq "package.json pins $package for setup.sh to read" \
    "$(jq -r --arg package "$package" '.devDependencies[$package]' "$root/package.json")" \
    "$(quoted_pin "$root/package.json" "$package")"
done

hook_line="$(report_hook_tool sample 1 2>&1)"
assert_eq 'a tool that was not installed prints one line' 1 "$(printf '%s\n' "$hook_line" | wc -l | tr -d ' ')"
assert_contains 'the line names the tool and the log' "$hook_line" "sample was not installed; the git hook that needs it says how to install it. Cause: $(setup_value LOG)"
assert_eq 'an installed tool prints nothing' '' "$(report_hook_tool sample 0 2>&1)"

mkdir -p "$hook_tmp/bin" "$hook_tmp/adopter" "$hook_tmp/other"
: >"$hook_tmp/adopter/lefthook.yml"
printf '#!/bin/sh\n[ "$1" = install ] && : >installed\n' >"$hook_tmp/bin/lefthook"
chmod 0755 "$hook_tmp/bin/lefthook"
PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter"
PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/other"
assert_file_exists 'lefthook install runs in a checkout with a lefthook.yml' "$hook_tmp/adopter/installed"
assert_file_absent 'a checkout without a lefthook.yml is left alone' "$hook_tmp/other/installed"
printf 'remotes:\n  - git_url: https://example.test/hooks\n' >"$hook_tmp/adopter/lefthook.yml"
assert_contains 'a remote that lefthook install skipped is reported' \
  "$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)" 'not installed completely'
mkdir -p "$hook_tmp/adopter/.git/info/lefthook-remotes/hooks/.git"
assert_eq 'a fetched remote is not reported' '' \
  "$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)"
printf '#!/bin/sh\nexit 1\n' >"$hook_tmp/bin/lefthook"
hook_line="$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)"
assert_contains 'a failed lefthook install says what to run' "$hook_line" \
  "the git hooks were not installed completely in $hook_tmp/adopter; correct the cause, then run 'lefthook install' there"
assert_not_contains 'setup.sh leaves core.hooksPath alone, because lefthook install fails when it is set' "$script_text" 'hooksPath'
rm -rf "$hook_tmp"

[[ $FAILED -eq 0 ]] || exit 1
