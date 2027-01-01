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

assert_same_bytes() {
  cmp -s "$2" "$3"
  assert_exit "$1" 0 "$?"
}

assert_eq 'setup.sh ends with exit 0 (cache-build contract)' 'exit 0' "$(tail -n 1 "$script")"

node_pin_repo="$(tr -d '[:space:]' <"$root/.node-version")"
declared NODE_FALLBACK_VERSION '[0-9][0-9.]*' \
  "setup.sh declares a Node fallback pin (NODE_FALLBACK_VERSION='<version>')" '<version>'
assert_eq 'setup.sh Node fallback pin matches the repo .node-version' \
  "$node_pin_repo" "$decl"

declared STAMP '.*' 'setup.sh declares a stamp path' '...'
assert_contains 'README documents the stamp path the script writes' \
  "$readme_text" "$decl"

declared STATUS_JSON '.*' 'setup.sh declares a degraded-tool status JSON path' '...'
assert_contains 'README documents the status JSON path the script writes' \
  "$readme_text" "$decl"

stamp_ln="$(grep -n '>"[$]STAMP"' "$script" | head -n 1 | cut -d: -f1)"
status_ln="$(grep -n 'write_status_json "\$DEGRADED_EVENTS"' "$script" | head -n 1 | cut -d: -f1)"
if [[ -n "$status_ln" && -n "$stamp_ln" && "$status_ln" -lt "$stamp_ln" ]]; then
  pass 'degraded-tool status JSON is written atomically before the completion stamp'
else
  fail 'degraded-tool status JSON is written atomically before the completion stamp' \
    "status write at line '${status_ln:-none}', stamp write at line '${stamp_ln:-none}'"
fi

declared GH_VERSION '[0-9][0-9.]*' "setup.sh declares a gh pin (GH_VERSION='<version>')" '<version>'
gh_pin="$decl"

declared GH_SHA256 '[0-9a-f]\{64\}' 'setup.sh declares a 64-hex gh asset checksum (GH_SHA256)' '<64 hex chars>'
declared GH_SHA256_ARM64 '[0-9a-f]\{64\}' 'setup.sh declares a 64-hex gh asset checksum for arm64 (GH_SHA256_ARM64)' '<64 hex chars>'

assert_contains 'setup.sh verifies the gh asset before installing it' \
  "$script_text" 'sha256sum --check --strict'
assert_contains 'README documents the gh version the script installs' \
  "$readme_text" "$gh_pin"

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
published_error_line="  printf 'vault-exec: %s\n' \"\$1\" >&2"
if [[ "${VAULT_EXEC_MARKER:-}" == "$published_error_line" ]]; then
  pass 'setup.sh knows vault-exec by a line of every published copy'
else
  fail 'setup.sh knows vault-exec by a line of every published copy' \
    "VAULT_EXEC_MARKER in components/cloud-environment/setup.sh must be the line that every published vault-exec holds and no other program does. Fix: set it to exactly: $published_error_line. Not a fix: editing the line in this test, because installed copies keep the published one."
fi
if grep -qxF "$published_error_line" "$vault_exec_src"; then
  pass 'vault-exec holds the line setup.sh knows it by'
else
  fail 'vault-exec holds the line setup.sh knows it by' \
    "$vault_exec_rel lacks the line by which setup.sh tells that the file is ours. Fix: put back exactly this line, indentation included: $published_error_line. Not a fix: editing the line in this test or in VAULT_EXEC_MARKER, because installed copies would then get no updates."
fi
assert_contains 'README documents the vault-exec install path' \
  "$readme_text" 'to `~/.local/bin/vault-exec`'

ve_tmp="$(mktemp -d "$TEST_TMPDIR/ve_tmp.XXXXXX")" || exit 2
ve_dest="$ve_tmp/home/.local/bin/vault-exec"
install_vault_exec "$vault_exec_src" "$ve_dest"
rc=$?
assert_exit 'vault-exec installs into a missing ~/.local/bin' 0 "$rc"
assert_same_bytes 'the installed vault-exec is the component file' "$vault_exec_src" "$ve_dest"
if [[ -n "$(find "$ve_dest" -perm 0755 2>/dev/null)" ]]; then
  pass 'the installed vault-exec has mode 0755'
else
  fail 'the installed vault-exec has mode 0755' "$(ls -l "$ve_dest")"
fi
installed_copy_from_2026_10="#!/bin/bash
# melodic-software/standards cloud-environment vault-exec
usage() {
$published_error_line
}"
installed_copy_without_comment="#!/bin/bash
usage() {
$published_error_line
}"
for installed_copy in "$installed_copy_from_2026_10" "$installed_copy_without_comment"; do
  printf '%s\n' "$installed_copy" >"$ve_dest"
  install_vault_exec "$vault_exec_src" "$ve_dest"
  rc=$?
  if [[ $rc -eq 0 ]] && cmp -s "$vault_exec_src" "$ve_dest"; then
    pass 'an installed copy of ours is replaced'
  else
    fail 'an installed copy of ours is replaced' \
      "install_vault_exec exited $rc and did not replace this installed copy: $installed_copy. Fix: if a check of the line setup.sh knows vault-exec by failed above, follow its fix; otherwise repair install_marked in components/cloud-environment/setup.sh. Not a fix: editing this sample, because machines hold such copies."
  fi
done
foreign_vault_exec="#!/bin/bash
usage() {
  printf 'vault-exec: %s\n' \"\$reason\" >&2
}"
printf '%s\n' "$foreign_vault_exec" >"$ve_dest"
cp "$ve_dest" "$ve_tmp/foreign"
install_vault_exec "$vault_exec_src" "$ve_dest"
rc=$?
assert_nonzero 'a vault-exec without the marker is not replaced' "$rc"
assert_same_bytes 'the foreign vault-exec is left byte-identical' "$ve_dest" "$ve_tmp/foreign"
printf '%s\n' '<html>not found</html>' >"$ve_tmp/fetched"
install_vault_exec "$ve_tmp/fetched" "$ve_tmp/fresh/vault-exec"
rc=$?
assert_nonzero 'a fetched file without the marker is refused' "$rc"
assert_file_absent 'a refused fetch installs nothing' "$ve_tmp/fresh/vault-exec"

pp_rel='components/cloud-environment/pages-publish'
pp_src="$root/$pp_rel"
assert_eq 'setup.sh fetches pages-publish from its published path' \
  "https://raw.githubusercontent.com/melodic-software/standards/main/$pp_rel" \
  "$(setup_value PAGES_PUBLISH_URL)"
pp_marker="$(setup_value PAGES_PUBLISH_MARKER)"
grep -qxF "$pp_marker" "$pp_src"
rc=$?
assert_exit 'pages-publish carries the marker setup.sh installs by' 0 "$rc"
pp_tmp="$(mktemp -d "$TEST_TMPDIR/pp_tmp.XXXXXX")" || exit 2
pp_dest="$pp_tmp/home/.local/bin/pages-publish"
install_pages_publish "$pp_src" "$pp_dest"
rc=$?
assert_exit 'pages-publish installs into a missing ~/.local/bin' 0 "$rc"
assert_same_bytes 'the installed pages-publish is the component file' "$pp_src" "$pp_dest"
printf '%s\n' '#!/bin/bash' 'echo someone else' >"$pp_dest"
cp "$pp_dest" "$pp_tmp/foreign"
install_pages_publish "$pp_src" "$pp_dest"
rc=$?
assert_exit 'a pages-publish without the marker is refused as not ours (2)' 2 "$rc"
assert_same_bytes 'the foreign pages-publish is left byte-identical' "$pp_dest" "$pp_tmp/foreign"
install_pages_publish "$vault_exec_src" "$pp_tmp/fresh/pages-publish"
rc=$?
assert_exit 'a fetched file with the wrong marker is refused (1)' 1 "$rc"
assert_file_absent 'a refused fetch installs no pages-publish' "$pp_tmp/fresh/pages-publish"

ai_src="$root/components/global-agent-instructions/instructions.md"
assert_eq 'setup.sh fetches the agent instructions from their published path' \
  'https://raw.githubusercontent.com/melodic-software/standards/main/components/global-agent-instructions/instructions.md' \
  "$(setup_value AGENT_INSTRUCTIONS_URL)"
ai_tmp="$(mktemp -d "$TEST_TMPDIR/ai_tmp.XXXXXX")" || exit 2
ai_dest="$ai_tmp/home/.claude/CLAUDE.md"
ai_install() (
  ai_answer="$1"
  # shellcheck disable=SC2329 # false-positive: install_agent_instructions in the sourced setup.sh calls it
  fetch_to() { [[ -n "$ai_answer" ]] && cp "$ai_answer" "$2"; }
  install_agent_instructions "$ai_dest"
)
ai_install ''
rc=$?
assert_nonzero 'a failed download of the agent instructions is reported' "$rc"
assert_contains 'without any copy, the file tells the agent that the instructions are missing' \
  "$(cat "$ai_dest")" 'could not be downloaded'
ai_install "$ai_src"
rc=$?
assert_exit 'the agent instructions install' 0 "$rc"
assert_same_bytes 'the installed agent instructions are the component file' "$ai_src" "$ai_dest"
printf '%s\n' '<html>not found</html>' >"$ai_tmp/page"
ai_install "$ai_tmp/page"
rc=$?
assert_nonzero 'a page that is not the agent instructions is refused' "$rc"
assert_same_bytes 'a refused download keeps the last agent instructions' "$ai_src" "$ai_dest"

as_src="$root/components/global-agent-settings/rendered/claude-code.json"
assert_eq 'setup.sh fetches the agent settings from their published path' \
  'https://raw.githubusercontent.com/melodic-software/standards/main/components/global-agent-settings/rendered/claude-code.json' \
  "$(setup_value AGENT_SETTINGS_URL)"
as_tmp="$(mktemp -d "$TEST_TMPDIR/as_tmp.XXXXXX")" || exit 2
as_dest="$as_tmp/home/.claude/settings.json"
as_install() (
  as_answer="$1"
  LOG="$as_tmp/setup.log"
  # shellcheck disable=SC2329 # false-positive: install_agent_settings in the sourced setup.sh calls it
  fetch_to() { [[ -n "$as_answer" ]] && cp "$as_answer" "$2"; }
  install_agent_settings "$as_dest"
)
as_install ''
rc=$?
assert_nonzero 'a failed download of the agent settings is reported' "$rc"
assert_file_absent 'a failed download writes no settings' "$as_dest"
as_install "$as_src"
rc=$?
assert_exit 'the agent settings install' 0 "$rc"
assert_eq 'without earlier settings, the file holds the shared ones' "$(jq -S . "$as_src")" "$(jq -S . "$as_dest")"
printf '%s\n' '{"hooks":{"Stop":[]},"outputStyle":"default","permissions":{"allow":["Bash(ls)"],"deny":["Read(/x)","RemoteTrigger"]}}' >"$as_dest"
as_install "$as_src"
as_install "$as_src"
assert_eq 'the settings of the platform stay, and shared values win' '[{"Stop":[]},"Concise",["Bash(ls)"]]' \
  "$(jq -c '[.hooks, .outputStyle, .permissions.allow]' "$as_dest")"
assert_eq 'deny rules are combined, each once, also after a second build' \
  "$(jq -c '["Read(/x)", "RemoteTrigger"] + (.permissions.deny - ["RemoteTrigger"])' "$as_src")" \
  "$(jq -c '.permissions.deny' "$as_dest")"
cp "$as_dest" "$as_tmp/before"
printf '%s\n' '<html>not found</html>' >"$as_tmp/page"
as_install "$as_tmp/page"
rc=$?
assert_nonzero 'a page that is not the agent settings is refused' "$rc"
assert_same_bytes 'a refused download keeps the settings' "$as_tmp/before" "$as_dest"
assert_eq 'no temporary file is left' 'settings.json' "$(ls "${as_dest%/*}")"

ri_tmp="$(mktemp -d "$TEST_TMPDIR/ri_tmp.XXXXXX")" || exit 2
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
assert_eq 'every gh extension pin has a repository, a version, and a checksum for each asset' '' \
  "$(sed -n '/^GH_EXTENSION_PINS=(/,/^)/{//!p}' "$script" | grep -vE "^  '[^|/ ]+/[^|/ ]+\|[0-9.]+(\|[^| ]+\|[0-9a-f]{64})+'$")"
ext_tmp="$(mktemp -d "$TEST_TMPDIR/ext_tmp.XXXXXX")" || exit 2
printf '#!/usr/bin/env bash\necho ok\n' >"$ext_tmp/sample-bin"
ext_sha="$(sha256sum "$ext_tmp/sample-bin" | awk '{print $1}')"
install_pinned_gh_extension_file 'github/gh-sample' '1.2.3' "$ext_tmp/sample-bin" "$ext_sha" "$ext_tmp/extensions"
rc=$?
assert_exit 'install_pinned_gh_extension_file installs a verified binary and manifest' 0 "$rc"
assert_same_bytes 'the installed gh extension binary matches the verified source' "$ext_tmp/sample-bin" "$ext_tmp/extensions/gh-sample/gh-sample"
assert_eq 'the installed gh extension manifest records owner, tag, and pinned status' \
  $'owner: github\nname: gh-sample\nhost: github.com\ntag: v1.2.3\nispinned: true\npath: '"$ext_tmp/extensions/gh-sample/gh-sample" \
  "$(cat "$ext_tmp/extensions/gh-sample/manifest.yml")"
printf '#!/usr/bin/env bash\necho ok-v2\n' >"$ext_tmp/sample-bin-v2"
ext_sha_v2="$(sha256sum "$ext_tmp/sample-bin-v2" | awk '{print $1}')"
install_pinned_gh_extension_file 'github/gh-sample' '1.2.4' "$ext_tmp/sample-bin-v2" "$ext_sha_v2" "$ext_tmp/extensions"
rc=$?
assert_exit 'install_pinned_gh_extension_file atomically upgrades an existing extension' 0 "$rc"
assert_same_bytes 'upgraded gh extension binary matches new verified source' "$ext_tmp/sample-bin-v2" "$ext_tmp/extensions/gh-sample/gh-sample"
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
mkdir "$ext_tmp/machine-bin"
printf '#!/bin/sh\necho "$MACHINE"\n' >"$ext_tmp/machine-bin/uname"
printf '#!/bin/bash\nprintf "%%s" "${*: -1}" >"${*: -2:1}"\n' >"$ext_tmp/machine-bin/curl"
printf '#!/bin/sh\nread -r sum file && echo "$(cat "$file") $sum" >>"$CHECKED"\n' >"$ext_tmp/machine-bin/sha256sum"
chmod 0755 "$ext_tmp/machine-bin/"*
checked_on() (
  export MACHINE="$1" CHECKED="$ext_tmp/$1.checked" XDG_DATA_HOME="$ext_tmp/$1"
  LOG=/dev/null DEGRADED_EVENTS="$ext_tmp/$1.missing"
  PATH="$ext_tmp/machine-bin:$PATH" install_pinned_gh_extensions
  cat "$CHECKED"
)
pinned_for() {
  sed -nE "s#^  '([^|]+)\|([0-9.]+)\|(.*\|)?($1)\|([0-9a-f]{64}).*#https://github.com/\1/releases/download/v\2/\4 \5#p" "$script"
}
assert_eq 'an x86_64 machine gets the amd64 file and checksum of every extension' "$(pinned_for linux-amd64)" "$(checked_on x86_64)"
assert_file_absent 'an x86_64 machine misses no extension' "$ext_tmp/x86_64.missing"
assert_eq 'an aarch64 machine gets the arm64 file and checksum of every extension' "$(pinned_for linux-arm64)" "$(checked_on aarch64)"
assert_file_absent 'an aarch64 machine misses no extension' "$ext_tmp/aarch64.missing"
assert_eq 'an extension without a file for the machine is reported' \
  "$(pinned_for linux-amd64 | sed -E $'s#^https://github.com/([^/]+/[^/]+)/.*#\\1\tno pinned asset linux-riscv64#')" \
  "$(
    checked_on riscv64 2>/dev/null
    cat "$ext_tmp/riscv64.missing"
  )"
for ext_pin in 'github/gh-stack' 'github/gh-actions-lock' 'github/gh-pr-artifact' 'melodic-software/gh-preflight'; do
  assert_contains "setup.sh pins $ext_pin" "$script_text" "$ext_pin|"
  assert_contains "README documents $ext_pin" "$readme_text" "$ext_pin"
done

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

read -ra ci_release_tools <<<"$(sed -n 's/^CI_RELEASE_TOOLS=(\(.*\))$/\1/p' "$script")"
assert_contains 'shfmt is installed from its CI action' " ${ci_release_tools[*]} " ' shfmt '
for tool in "${ci_release_tools[@]}"; do
  assert_contains "README names $tool among the tools that CI pins" "$(grep '^- \*\*Versions\*\*' "$readme")" "\`$tool\`"
done

HOOK_BIN_DIR="$hook_tmp/released"
mkdir -p "$HOOK_BIN_DIR" "$hook_tmp/release-bin"
cat >"$hook_tmp/release-bin/curl" <<'SH'
#!/bin/bash
url="${*: -3:1}" destination="${*: -1}"
case "$url" in
  */_shared/install-release.sh)
    echo 'mkdir -p "$RUNNER_TEMP/ci-workflows/bin" && bash "${0%/*}/download-verified.sh" >"$RUNNER_TEMP/ci-workflows/bin/$BIN"'
    ;;
  */_shared/download-verified.sh)
    echo 'if [[ "$RUNNER_ARCH" == ARM64 ]]; then echo "$URL_ARM64 $SHA256_ARM64 $ARCHIVE_MEMBER_ARM64"; else echo "$URL $SHA256 $ARCHIVE_MEMBER"; fi'
    ;;
  */install-sqruff.sh)
    echo 'actions="$(dirname "$0")/.." && URL=release SHA256=own-pin ARCHIVE_MEMBER=sqruff URL_ARM64=arm-release SHA256_ARM64=arm-pin ARCHIVE_MEMBER_ARM64=sqruff bash "$actions/_shared/install-release.sh"'
    ;;
  */install-golangci-lint/install-linux.sh)
    echo 'actions="$(dirname "$0")/.." && URL="$GOLANGCI_LINT_VERSION" SHA256="$GOLANGCI_LINT_SHA256" ARCHIVE_MEMBER=golangci-lint bash "$actions/_shared/install-release.sh"'
    ;;
  */install-golangci-lint/action.yml) printf 'inputs:\n  version:\n    default: 1.2.3\n  sha256:\n    default: pin-of-ci\n' ;;
  */install-hadolint.sh)
    echo 'mkdir -p "$RUNNER_TEMP/ci-workflows/hadolint" && echo "from CI" >"$RUNNER_TEMP/ci-workflows/hadolint/hadolint"'
    ;;
  */check-lua/action.yml)
    printf '      env:\n        STYLUA_VERSION: 2.7.0\n        STYLUA_SHA256: stylua-pin\n        SELENE_VERSION: 0.33.0\n        SELENE_SHA256: selene-pin\n'
    ;;
  *) exit 1 ;;
esac >"$destination"
SH
printf '#!/bin/sh\necho "$MACHINE"\n' >"$hook_tmp/release-bin/uname"
chmod 0755 "$hook_tmp/release-bin/"*
hook_line="$(MACHINE=x86_64 PATH="$hook_tmp/release-bin:$PATH" install_ci_release_tools 2>&1)"
assert_eq 'sqruff installs with the installer of CI and its shared part' \
  'release own-pin sqruff' "$(cat "$HOOK_BIN_DIR/sqruff")"
assert_eq 'golangci-lint installs with the installer, the pin and the shared part of CI' \
  '1.2.3 pin-of-ci golangci-lint' "$(cat "$HOOK_BIN_DIR/golangci-lint")"
assert_eq 'hadolint installs with the installer of CI' 'from CI' "$(cat "$HOOK_BIN_DIR/hadolint")"
assert_eq 'stylua installs with the pin and shared installer of CI' \
  'https://github.com/JohnnyMorganz/StyLua/releases/download/v2.7.0/stylua-linux-x86_64.zip stylua-pin stylua' \
  "$(cat "$HOOK_BIN_DIR/stylua")"
assert_eq 'selene installs with the pin and shared installer of CI' \
  'https://github.com/Kampfkarren/selene/releases/download/0.33.0/selene-light-0.33.0-linux.zip selene-pin selene' \
  "$(cat "$HOOK_BIN_DIR/selene")"
assert_eq 'gh installs with its pin and the shared installer of CI' \
  "https://github.com/cli/cli/releases/download/v$gh_pin/gh_${gh_pin}_linux_amd64.tar.gz $(setup_value GH_SHA256) gh_${gh_pin}_linux_amd64/bin/gh" \
  "$(cat "$HOOK_BIN_DIR/gh")"
assert_eq 'only the tools whose CI action could not be read are reported' \
  "$(printf '%s\n' "${ci_release_tools[@]}" lychee osv-scanner | sort)" \
  "$(sed -n 's/^cloud setup: \(.*\) was not installed.*/\1/p' <<<"$hook_line" | sort)"
mkdir -p "$hook_tmp/released-arm64"
hook_line="$(HOOK_BIN_DIR="$hook_tmp/released-arm64" MACHINE=aarch64 PATH="$hook_tmp/release-bin:$PATH" install_ci_release_tools 2>&1)"
assert_eq 'an aarch64 machine gets the arm64 build of gh' \
  "https://github.com/cli/cli/releases/download/v$gh_pin/gh_${gh_pin}_linux_arm64.tar.gz $(setup_value GH_SHA256_ARM64) gh_${gh_pin}_linux_arm64/bin/gh" \
  "$(cat "$hook_tmp/released-arm64/gh")"
assert_eq 'an installer of CI gets the architecture of an aarch64 machine' \
  'arm-release arm-pin sqruff' "$(cat "$hook_tmp/released-arm64/sqruff")"
assert_file_absent 'an aarch64 machine never gets an amd64 build' "$hook_tmp/released-arm64/selene"
assert_contains 'a tool without a pinned build for the machine is reported with that reason' "$hook_line" \
  'selene was not installed, because it has no pinned build for Linux arm64.'

hook_line="$(report_hook_tool sample 1 2>&1)"
assert_eq 'a tool that was not installed prints one line' 1 "$(printf '%s\n' "$hook_line" | wc -l | tr -d ' ')"
assert_contains 'the line names the tool, the fix and the log' "$hook_line" \
  "sample was not installed. Fix: the git hook that needs it says how to install it. Not a fix: skipping that hook. Cause: $(setup_value LOG)"
assert_eq 'an installed tool prints nothing' '' "$(report_hook_tool sample 0 2>&1)"

HOOK_BIN_DIR="$hook_tmp/linked"
HOOK_NPM_DIR="$hook_tmp/npm"
mkdir -p "$HOOK_BIN_DIR" "$hook_tmp/registry-bin"
cat >"$hook_tmp/registry-bin/curl" <<'SH'
#!/bin/bash
url="${*: -3:1}" destination="${*: -1}"
case "$url" in
  */standards/main/*) cp "$TEST_STANDARDS_ROOT/${url##*/standards/main/}" "$destination" ;;
  *) exit 1 ;;
esac
SH
cat >"$hook_tmp/registry-bin/npm" <<'SH'
#!/bin/bash
echo "$*" >>"$TEST_NPM_CALLS"
[[ "$1" != "$TEST_NPM_FAILS_ON" ]] || exit 1
bin="$TEST_NPM_DIR/node_modules/.bin"
mkdir -p "$bin"
for tool in lefthook markdownlint-cli2 biome ast-grep knip; do
  install -m 0755 /dev/null "$bin/$tool"
done
SH
chmod 0755 "$hook_tmp/registry-bin/"*
npm_hook_output() {
  PATH="$hook_tmp/registry-bin:$PATH" TEST_STANDARDS_ROOT="$root" TEST_NPM_DIR="$HOOK_NPM_DIR" \
    TEST_NPM_CALLS="$hook_tmp/npm-calls" TEST_NPM_FAILS_ON="$1" install_npm_hook_tools 2>&1
}
assert_eq 'an npm install that works prints nothing' '' "$(npm_hook_output none)"
npm_calls="$(cat "$hook_tmp/npm-calls")"
assert_eq 'every npm tool installs from the lock file' "ci --prefix $HOOK_NPM_DIR --ignore-scripts --no-audit --no-fund" "$npm_calls"
for tool in lefthook markdownlint-cli2 biome ast-grep knip; do
  assert_file_exists "$tool is linked into the bin directory" "$HOOK_BIN_DIR/$tool"
done
hook_line="$(npm_hook_output ci)"
lefthook_pin="$(jq -r '.devDependencies.lefthook' "$root/package.json")"
assert_contains 'a missing lefthook says that no hook runs and which command installs it' "$hook_line" \
  "lefthook was not installed, so no git hook runs. Fix: run 'npm install --global lefthook@$lefthook_pin', then 'lefthook install' in the checkout. Not a fix: committing without the hooks"
assert_eq 'a failed lock-file install reports every npm tool' 5 "$(grep -c 'was not installed' <<<"$hook_line")"

HOOK_PYTHON_DIR="$hook_tmp/python"
mkdir -p "$hook_tmp/python-bin"
cat >"$hook_tmp/python-bin/curl" <<'SH'
#!/bin/bash
url="${*: -3:1}" destination="${*: -1}"
case "$url" in
  */hashed/sample-requirements.txt) echo 'sample==2.0.0 --hash=sha256:aaaa' >"$destination" ;;
  */gdtoolkit-requirements.txt) [[ -n "${TEST_GDTOOLKIT_LOCK:-}" ]] || { printf 404 && exit 22; } && echo "$TEST_GDTOOLKIT_LOCK" >"$destination" ;;
  */complexipy-requirements.txt | */tombi-requirements.txt | */ty-requirements.txt) printf 404 && exit 22 ;;
  */gdscript.mjs) echo 'const PINNED_GDTOOLKIT_VERSION = "4.7.1";' >"$destination" ;;
  */complexipy.mjs) echo 'const PINNED_COMPLEXIPY_VERSION = "2.4.6";' >"$destination" ;;
  */ty.mjs) echo 'const PINNED_TY_VERSION = "5.4.3";' >"$destination" ;;
  */tombi.mjs) echo 'const PINNED_TOMBI_VERSION = "3.2.1";' >"$destination" ;;
  */pin.mjs) echo 'const PINNED_SAMPLE_VERSION = "1.0.0";' >"$destination" ;;
  */versioned/*) printf 404 && exit 22 ;;
  */unavailable/*) printf 503 && exit 22 ;;
  */truncated/*) printf 200 && exit 18 ;;
  *) exit 1 ;;
esac
SH
cat >"$hook_tmp/python-bin/uv" <<'SH'
#!/bin/bash
echo "$*" >>"$TEST_UV_CALLS"
[[ "$1 $2" != "$TEST_UV_FAILS_ON" ]] || exit 1
[[ "$1" != venv ]] || rm -rf "${5:?}"
[[ "$1 $2" == 'pip install' ]] || exit 0
for command in ${TEST_UV_COMMANDS:-sample samplelint}; do
  install -D -m 0755 /dev/null "$5/bin/$command"
done
SH
chmod 0755 "$hook_tmp/python-bin/"*
python_tool_install() {
  : >"$hook_tmp/uv-calls"
  PATH="$hook_tmp/python-bin:$PATH" TEST_UV_CALLS="$hook_tmp/uv-calls" TEST_UV_FAILS_ON="$2" \
    install_uv_hook_tool sample "https://example.test/$1/pin.mjs" quoted_pin PINNED_SAMPLE_VERSION "$hook_tmp/sample-pin"
}
python_tool_install hashed none
rc=$?
assert_exit 'a Python tool with a hashed requirements file installs' 0 "$rc"
uv_calls="$(cat "$hook_tmp/uv-calls")"
assert_contains 'its install checks the hashes of that file' "$uv_calls" "--require-hashes --requirement $hook_tmp/sample-pin"
assert_not_contains 'its install does not use the version constant' "$uv_calls" 'sample==1.0.0'
assert_eq 'its command is linked into the bin directory' "$HOOK_PYTHON_DIR/sample/bin/sample" "$(readlink "$HOOK_BIN_DIR/sample")"
PATH="$hook_tmp/python-bin:$PATH" TEST_UV_CALLS="$hook_tmp/uv-calls" TEST_UV_FAILS_ON=none \
  install_uv_hook_tool sample 'https://example.test/hashed/pin.mjs' quoted_pin PINNED_SAMPLE_VERSION "$hook_tmp/sample-pin" samplelint
assert_eq 'a command with another name than its package is linked' "$HOOK_PYTHON_DIR/sample/bin/samplelint" "$(readlink "$HOOK_BIN_DIR/samplelint")"
python_tool_install hashed 'pip install'
rc=$?
assert_nonzero 'a failed hash check fails the install' "$rc"
assert_not_contains 'a failed hash check does not fall back to the version constant' "$(cat "$hook_tmp/uv-calls")" 'tool install'
python_tool_install versioned none
rc=$?
assert_exit 'a Python tool without a hashed requirements file installs' 0 "$rc"
assert_eq 'its version is the constant that CI pins' 'tool install --force sample==1.0.0' "$(cat "$hook_tmp/uv-calls")"
for fetch_failure in unavailable truncated; do
  python_tool_install "$fetch_failure" none
  rc=$?
  assert_nonzero "a hashed requirements file that is $fetch_failure fails the install" "$rc"
  assert_eq "a hashed requirements file that is $fetch_failure installs nothing without hashes" '' "$(cat "$hook_tmp/uv-calls")"
done

: >"$hook_tmp/uv-calls"
PATH="$hook_tmp/python-bin:$PATH" TEST_UV_CALLS="$hook_tmp/uv-calls" TEST_UV_FAILS_ON=none \
  install_registry_hook_tools >/dev/null 2>&1
assert_eq 'complexipy, tombi, ty and gdtoolkit install at the versions that CI pins' \
  $'tool install --force complexipy==2.4.6\ntool install --force gdtoolkit==4.7.1\ntool install --force tombi==3.2.1\ntool install --force ty==5.4.3' "$(sort "$hook_tmp/uv-calls")"

install_locked_gdtoolkit() (
  HOOK_BIN_DIR="$hook_tmp/$1"
  mkdir -p "$HOOK_BIN_DIR"
  PATH="$hook_tmp/python-bin:/usr/bin:/bin" TEST_GDTOOLKIT_LOCK='gdtoolkit==4.7.1 --hash=sha256:aaaa' \
    TEST_UV_CALLS="$hook_tmp/uv-calls" TEST_UV_COMMANDS="$2" TEST_UV_FAILS_ON="$3" \
    install_registry_hook_tools 2>&1 | grep -oE '^cloud setup: gd[a-z]+ was not installed' | sort
)
links_in() { find "$hook_tmp/$1" -type l -printf '%f %l\n' | sort; }
gdtoolkit_bin="$HOOK_PYTHON_DIR/gdtoolkit/bin"
assert_eq 'a hashed gdtoolkit with both of its commands reports nothing' '' "$(install_locked_gdtoolkit gd-both 'gdlint gdformat' none)"
assert_eq 'both commands of a hashed gdtoolkit are linked' \
  "gdformat $gdtoolkit_bin/gdformat"$'\n'"gdlint $gdtoolkit_bin/gdlint" "$(links_in gd-both)"
assert_eq 'a command that the package does not have is reported with its name, and not the tool' \
  'cloud setup: gdformat was not installed' "$(install_locked_gdtoolkit gd-partial gdlint none)"
assert_eq 'only the command that the package has is linked' "gdlint $gdtoolkit_bin/gdlint" "$(links_in gd-partial)"
assert_eq 'a wrong hash of a tool with two commands names the tool' 'cloud setup: gdtoolkit was not installed' \
  "$(install_locked_gdtoolkit gd-wrong-hash 'gdlint gdformat' 'pip install')"
assert_eq 'a wrong hash of a tool with two commands links nothing' '' "$(links_in gd-wrong-hash)"

apt_bin="$hook_tmp/apt-bin"
mkdir -p "$apt_bin"
cat >"$apt_bin/apt-get" <<'SH'
#!/bin/bash
echo "$*" >>"$TEST_APT_CALLS"
[[ "$1" != install ]] || printf '#!/bin/sh\n' >"${0%/*}/planted-command"
[[ "$1" != install ]] || chmod 0755 "${0%/*}/planted-command"
SH
chmod 0755 "$apt_bin/apt-get"
export TEST_APT_CALLS="$hook_tmp/apt-calls"
install_planted() { PATH="$apt_bin:$PATH" install_missing_packages planted-command:planted-package bash 2>&1; }
assert_eq 'a missing command is installed from its Ubuntu package and not reported' '' "$(install_planted)"
assert_eq 'apt installs only the package of the missing command' \
  $'update -y\ninstall -y --no-install-recommends planted-package' "$(cat "$TEST_APT_CALLS")"
: >"$TEST_APT_CALLS"
assert_eq 'apt does not run when every command is there' '' "$(install_planted)$(cat "$TEST_APT_CALLS")"
rm "$apt_bin/planted-command"
printf '#!/bin/sh\nexit 100\n' >"$apt_bin/apt-get"
assert_contains 'a package that apt cannot install is reported' "$(install_planted)" 'planted-command was not installed.'

cat >"$apt_bin/curl" <<'SH'
#!/bin/bash
[[ "${*: -3:1}" == */actions/psscriptanalyzer/action.yml ]] || exit 1
printf 'inputs:\n  analyzer-version:\n    default: %s\n' "${TEST_VERSION:-9.8.7}" >"${*: -1}"
SH
printf '#!/bin/sh\nfor last; do :; done\necho "$last" >>"$TEST_APT_CALLS"\n' >"$apt_bin/pwsh"
chmod 0755 "$apt_bin/curl" "$apt_bin/pwsh"
assert_eq 'PSScriptAnalyzer is installed at the version of its CI action' \
  'Install-PSResource PSScriptAnalyzer -Version 9.8.7 -Scope AllUsers -TrustRepository' \
  "$(PATH="$apt_bin:$PATH" install_psscriptanalyzer 2>&1 && cat "$TEST_APT_CALLS")"
: >"$TEST_APT_CALLS"
assert_eq 'a value that is not a version does not reach PowerShell' '' \
  "$(
    TEST_VERSION='9.8.7;planted' PATH="$apt_bin:$PATH" install_psscriptanalyzer >/dev/null 2>&1
    cat "$TEST_APT_CALLS"
  )"
printf '#!/bin/sh\nexit 1\n' >"$apt_bin/pwsh"
assert_contains 'a failed PSScriptAnalyzer install is reported' \
  "$(PATH="$apt_bin:$PATH" install_psscriptanalyzer 2>&1)" 'PSScriptAnalyzer was not installed.'

declare -A other_source=(
  [bash]='part of the image'
  [gdformat]='command of gdtoolkit'
  [gdlint]='command of gdtoolkit'
  ["gh-preflight"]='extension of gh that setup.sh installs'
  [go]='part of the image: https://code.claude.com/docs/en/cloud-environments#installed-tools'
  [gofmt]='part of Go in the image: https://code.claude.com/docs/en/cloud-environments#installed-tools'
  [jq]='part of the image: https://code.claude.com/docs/en/cloud-environments#installed-tools'
  [node]='setup.sh installs it with nvm'
  [pwsh]='command of the powershell package that setup.sh installs'
  [python3]='part of the image: https://code.claude.com/docs/en/cloud-environments#installed-tools'
)
tools_of_hooks() {
  grep -rhoE --include='*.sh' --exclude='*.test.sh' 'checks_(require|missing)_tool [A-Za-z][A-Za-z0-9-]*' "$@" |
    cut -d' ' -f2 | sort -u
}
printf '#!/bin/sh\nexit 1\n' >"$apt_bin/curl"
hook_log="$LOG"
LOG="$hook_tmp/every-installer.log"
for installer in install_ci_release_tools install_registry_hook_tools install_apt_hook_tools install_psscriptanalyzer; do
  PATH="$apt_bin:$PATH" "$installer" 2>/dev/null
done
installed_tools="$(sed -nE 's/^[^ ]+ (WARN )?([^ ]+) (installed for the git hooks|was not installed).*/\2/p' "$LOG")"
LOG="$hook_log"
tools_without_source() {
  local tool
  for tool in $(tools_of_hooks "$@"); do
    [[ -n "${other_source[$tool]:-}" ]] || grep -qxF -- "$tool" <<<"$installed_tools" || printf '%s\n' "$tool"
  done
}
hook_folders=("$root/.lefthook" "$root/components/lefthook")
assert_eq 'setup.sh installs each tool that a shared hook requires, or other_source above says where it comes from' '' \
  "$(tools_without_source "${hook_folders[@]}")"
assert_eq 'other_source names only tools that a shared hook requires' '' \
  "$(comm -23 <(printf '%s\n' "${!other_source[@]}" | sort) <(tools_of_hooks "${hook_folders[@]}"))"
mkdir -p "$hook_tmp/planted-hooks"
printf 'checks_require_tool gawk x\nchecks_require_tool planted-tool x\n' >"$hook_tmp/planted-hooks/hook.sh"
assert_eq 'a hook tool that nothing installs is found' planted-tool "$(tools_without_source "$hook_tmp/planted-hooks")"

deadline="$(setup_value HOOK_TOOLS_DEADLINE_SECONDS)"
assert_eq 'an install step gets the time that is left before the deadline' 50 \
  "$(SECONDS=$((deadline - 50)) && hook_tool_seconds_left)"
assert_eq 'an install step after the deadline is stopped after one second' 1 \
  "$(SECONDS=$((deadline + 50)) && hook_tool_seconds_left)"
assert_contains 'pip runs isolated from the current directory' "$(declare -f install_pygments)" 'python3 -I -m pip install'

mkdir -p "$hook_tmp/bin" "$hook_tmp/adopter" "$hook_tmp/other"
: >"$hook_tmp/adopter/lefthook.yml"
printf '#!/bin/sh\n[ "$1" = install ] && : >installed\n' >"$hook_tmp/bin/lefthook"
chmod 0755 "$hook_tmp/bin/lefthook"
cp -R "$hook_tmp/adopter" "$hook_tmp/second adopter"
PATH="$hook_tmp/bin:$PATH" install_hooks_in_checkouts '' "$hook_tmp/adopter" "$hook_tmp/other" "$hook_tmp/second adopter" "$hook_tmp/adopter"
assert_file_exists 'lefthook install runs in a checkout with a lefthook.yml' "$hook_tmp/adopter/installed"
assert_file_exists 'lefthook install runs in every such checkout' "$hook_tmp/second adopter/installed"
assert_file_absent 'a checkout without a lefthook.yml is left alone' "$hook_tmp/other/installed"
printf 'remotes:\n  - git_url: https://example.test/hooks\n  # - git_url: https://example.test/off\n' >"$hook_tmp/adopter/lefthook.yml"
assert_contains 'a remote that lefthook install skipped is reported' \
  "$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)" 'not installed completely'
mkdir -p "$hook_tmp/adopter/.git/info/lefthook-remotes/hooks/.git"
assert_eq 'a fetched remote is not reported' '' \
  "$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)"
printf '#!/bin/sh\nexit 1\n' >"$hook_tmp/bin/lefthook"
hook_line="$(PATH="$hook_tmp/bin:$PATH" install_checkout_hooks "$hook_tmp/adopter" 2>&1)"
assert_contains 'a failed lefthook install says what to run' "$hook_line" \
  "the git hooks were not installed completely in $hook_tmp/adopter. Fix: correct the cause, then run 'lefthook install' there. Not a fix: committing without the hooks"
rm "$hook_tmp/bin/lefthook"
assert_eq 'a checkout adds no second line when lefthook itself is missing' '' \
  "$(PATH="$hook_tmp/bin:/usr/bin:/bin" install_checkout_hooks "$hook_tmp/adopter" 2>&1)"

main_flow="${script_text##*MELODIC_SETUP_LIBONLY}"
for step in install_ci_release_tools install_registry_hook_tools install_psscriptanalyzer install_apt_hook_tools 'install_hooks_in_checkouts "$REPO_ROOT"'; do
  assert_contains "the script runs $step" "$main_flow" "$step"
done
after_wait="${main_flow#*$'\nwait\n'}"
if [[ "$after_wait" != "$main_flow" && "$after_wait" == *'>"$STAMP"'* && "${main_flow%%$'\nwait\n'*}" != *'>"$STAMP"'* ]]; then
  pass 'completion stamp is written only after the wait barrier'
else
  fail 'completion stamp is written only after the wait barrier' \
    "the main flow of setup.sh writes \$STAMP before 'wait', or lacks one of the two. Fix: write the stamp after 'wait'. Not a fix: removing 'wait'."
fi

status_tmp="$(mktemp -d "$TEST_TMPDIR/status_tmp.XXXXXX")" || exit 2
status_ok="$status_tmp/ok.json"
DEGRADED_EVENTS="$status_tmp/empty.tsv"
: >"$DEGRADED_EVENTS"
write_status_json "$DEGRADED_EVENTS" '2026-12-27T16:00:00Z' "$status_ok"
rc=$?
assert_exit 'write_status_json succeeds when no tools are degraded' 0 "$rc"
ok_summary="$(node -e "const d = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); console.log([d.schemaVersion, d.status, d.degradedCount, d.degradedTools.length, d.completedAt].join('|'));" "$status_ok")"
assert_eq 'clean status JSON records ok and 0 degraded tools' \
  '1|ok|0|0|2026-12-27T16:00:00Z' "$ok_summary"

status_deg="$status_tmp/degraded.json"
DEGRADED_EVENTS="$status_tmp/degraded.tsv"
: >"$DEGRADED_EVENTS"
record_degraded_tool 'biome' 'download failed: "403" \ timeout'
report_hook_tool 'ruff' 1 >/dev/null 2>&1
write_status_json "$DEGRADED_EVENTS" '2026-12-27T16:05:00Z' "$status_deg"
rc=$?
assert_exit 'write_status_json succeeds with degraded tools and JSON-escaped characters' 0 "$rc"
deg_summary="$(node -e "const d = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); console.log([d.status, d.degradedCount, d.degradedTools.map(t => t.tool + '=' + t.reason).join(';')].join('|'));" "$status_deg")"
assert_eq 'degraded status JSON records each degraded tool and escaped reason' \
  'degraded|2|biome=download failed: "403" \ timeout;ruff=ruff was not installed' "$deg_summary"
assert_eq 'atomic status JSON write leaves no temp files behind' '' \
  "$(find "$status_tmp" -maxdepth 1 -name '*.tmp.*')"

status_missing="$status_tmp/missing.json"
write_status_json "$status_tmp/does-not-exist.tsv" '2026-12-27T16:10:00Z' "$status_missing"
rc=$?
assert_exit 'write_status_json succeeds with unknown status when events file is missing' 0 "$rc"
missing_summary="$(node -e "const d = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); console.log([d.status, d.degradedCount, d.degradedTools.map(t => t.tool + '=' + t.reason).join(';')].join('|'));" "$status_missing")"
assert_eq 'missing events file fails closed as unknown rather than ok' \
  'unknown|1|setup-status=degraded-tool events file missing or unreadable' "$missing_summary"
assert_contains 'install_ci_release_tools records degraded status if mktemp fails' \
  "$(declare -f install_ci_release_tools)" "record_degraded_tool 'ci-release-tools' 'mktemp -d failed'"
assert_contains 'install_registry_hook_tools records degraded status if mktemp fails' \
  "$(declare -f install_registry_hook_tools)" "record_degraded_tool 'registry-hook-tools' 'mktemp -d failed'"

[[ $FAILED -eq 0 ]] || exit 1
