#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
TEST_TMPDIR="$(mktemp -d)"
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

tail -n 1 "$script" | grep -qx 'exit 0'
rc=$?
assert_exit 'setup.sh ends with exit 0 (cache-build contract)' 0 "$rc"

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

# shellcheck disable=SC2016 # the $ is a literal in the grep pattern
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

# shellcheck disable=SC2016 # the ${GH_VERSION} is literal text being searched for
assert_contains 'setup.sh fetches gh from the pinned upstream release asset' \
  "$script_text" 'https://github.com/cli/cli/releases/download/v${GH_VERSION}/'
assert_contains 'setup.sh verifies the gh asset before installing it' \
  "$script_text" 'sha256sum --check --strict'
assert_contains 'README documents the gh version the script installs' \
  "$readme_text" "$gh_pin"

declared SHFMT_VERSION '[0-9][0-9.]*' "setup.sh declares a shfmt pin (SHFMT_VERSION='<version>')" '<version>'
shfmt_pin="$decl"
declared SHFMT_SHA256 '[0-9a-f]\{64\}' 'setup.sh declares a 64-hex shfmt asset checksum (SHFMT_SHA256)' '<64 hex chars>'
# shellcheck disable=SC2016 # the ${SHFMT_VERSION} is literal text being searched for
assert_contains 'setup.sh fetches shfmt from the pinned upstream release asset' \
  "$script_text" 'https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/'
# shellcheck disable=SC2016 # the $ is a literal in the needle
assert_contains 'setup.sh verifies the shfmt asset before installing it' \
  "$script_text" 'printf '"'"'%s  %s\n'"'"' "$SHFMT_SHA256" "$SHFMT_ASSET"'
assert_contains 'README documents the shfmt version the script installs' \
  "$readme_text" "$shfmt_pin"
assert_contains 'README bootstrap URL matches the component path' \
  "$readme_text" \
  'raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/setup.sh'

# Do not `shellcheck source=` this: LIBONLY returns immediately, and following
# it marks the test bodies below unreachable (SC2317).
# shellcheck disable=SC1090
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
# shellcheck disable=SC2016 # the $ is a literal in the needle
assert_contains 'setup.sh installs vault-exec under the user home' \
  "$script_text" 'vault_exec_dest="$HOME/.local/bin/vault-exec"'
# shellcheck disable=SC2088 # the ~ is literal README text
assert_contains 'README documents the vault-exec install path' \
  "$readme_text" '~/.local/bin/vault-exec'

ve_tmp="$(mktemp -d "$TEST_TMPDIR/ve_tmp.XXXXXX")"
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
# shellcheck disable=SC2016 # the $ is a literal in the needle
assert_contains 'setup.sh installs pages-publish under the user home' \
  "$script_text" 'pages_publish_dest="$HOME/.local/bin/pages-publish"'
# shellcheck disable=SC2016 # the $ is a literal in the needle
assert_contains 'setup.sh names a foreign pages-publish in its WARN' \
  "$script_text" 'WARN pages-publish: $pages_publish_dest is not ours; left untouched'

pp_tmp="$(mktemp -d "$TEST_TMPDIR/pp_tmp.XXXXXX")"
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

ri_tmp="$(mktemp -d)"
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

ext_tmp="$(mktemp -d "$TEST_TMPDIR/ext_tmp.XXXXXX")"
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

[[ $FAILED -eq 0 ]] || exit 1
