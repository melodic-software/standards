#!/bin/bash
# Each parallel track deliberately reassigns LOG subshell-locally to its own temp log so track output never interleaves;
# shellcheck disable=SC2030,SC2031 # the main shell's LOG is untouched by design.
# Always exit 0 and finish within ~5 minutes, or the environment is not cached:
# https://code.claude.com/docs/en/cloud-environments#script-requirements
set -u

SCRIPT_VERSION='2026-12-30.2'
STAMP='/opt/melodic-env-setup.done'
STAMP_FALLBACK='/tmp/melodic-env-setup.done'
STATUS_JSON='/opt/melodic-env-setup-status.json'
STATUS_JSON_FALLBACK='/tmp/melodic-env-setup-status.json'
DEGRADED_EVENTS=''
VAULT_EXEC_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/vault-exec'
VAULT_EXEC_MARKER="  printf 'vault-exec: %s\n' \"\$1\" >&2"
PAGES_PUBLISH_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/pages-publish'
PAGES_PUBLISH_MARKER='# melodic-software/standards cloud-environment pages-publish'
AGENT_INSTRUCTIONS_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/global-agent-instructions/instructions.md'
AGENT_SETTINGS_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/global-agent-settings/rendered/claude-code.json'
CI_WORKFLOWS_RAW='https://raw.githubusercontent.com/melodic-software/ci-workflows/main'
CI_STATIC_ANALYSIS_TOOLS="$CI_WORKFLOWS_RAW/.github/actions/check-static-analysis/tools"
STANDARDS_RAW='https://raw.githubusercontent.com/melodic-software/standards/main'
HOOK_BIN_DIR='/usr/local/bin'
CI_RELEASE_TOOLS=(gitleaks shellcheck shfmt editorconfig-checker typos actionlint zizmor)
HOOK_NPM_DIR='/opt/melodic-git-hook-tools'
HOOK_PYTHON_DIR='/opt/melodic-git-hook-python-tools'
HOOK_TOOLS_DEADLINE_SECONDS='200'
NO_PINNED_BUILD=90
LOG='/var/log/melodic-env-setup.log'
SETUP_LOG="$LOG"
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >>"$LOG"; }
fetch_printing_status() { curl -fsSL --write-out '%{http_code}' --proto '=https' --connect-timeout 10 --max-time 30 --retry 2 --retry-delay 3 --retry-max-time 30 "$1" -o "$2" 2>>"$LOG"; }
fetch_to() { fetch_printing_status "$@" >/dev/null; }
fetch_standards_file() { fetch_to "$STANDARDS_RAW/$1" "$2"; }
download_release() { curl --fail --location --proto '=https' --tlsv1.2 --output "$2" "$1" >>"$LOG" 2>&1; }
scratch_file() { mktemp 2>/dev/null || echo "/tmp/melodic-$1.$$"; }

install_marked() {
  local marker="$1" src="$2" dest="$3" tmp="$3.install.$$"
  if ! bash -n "$src" 2>/dev/null || ! grep -qxF "$marker" "$src"; then
    return 1
  fi
  if [[ -e "$dest" ]] && ! grep -qxF "$marker" "$dest" 2>/dev/null; then
    return 2
  fi
  mkdir -p "${dest%/*}" || return 1
  if cp "$src" "$tmp" && chmod 0755 "$tmp" && mv -f "$tmp" "$dest"; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}
install_vault_exec() { install_marked "$VAULT_EXEC_MARKER" "$@"; }
install_pages_publish() { install_marked "$PAGES_PUBLISH_MARKER" "$@"; }

install_agent_instructions() {
  local dest="$1" fetched="$1.fetched.$$"
  mkdir -p "${dest%/*}" || return 1
  if fetch_to "$AGENT_INSTRUCTIONS_URL" "$fetched" && grep -q '^## ' "$fetched" && mv -f "$fetched" "$dest"; then
    return 0
  fi
  rm -f "$fetched"
  [[ -s "$dest" ]] ||
    printf '%s\n' "The user's global instructions could not be downloaded from $AGENT_INSTRUCTIONS_URL. Read them there before you start. If that fails too, say so first in your reply." >"$dest"
  return 1
}

install_agent_settings() {
  local dest="$1" fetched="$1.fetched.$$" merged="$1.merged.$$" current="$1" rc=1
  mkdir -p "${dest%/*}" || return 1
  [[ -s "$dest" ]] || current='/dev/null'
  if fetch_to "$AGENT_SETTINGS_URL" "$fetched" &&
    jq -n --slurpfile current "$current" --slurpfile shared "$fetched" '
      ($current[0] // {}) as $current | $shared[0] as $shared | ($current.permissions.deny // []) as $deny
      | $current * $shared | .permissions.deny = $deny + ($shared.permissions.deny - $deny)
    ' >"$merged" 2>>"$LOG" && mv -f "$merged" "$dest"; then
    rc=0
  fi
  rm -f "$fetched" "$merged"
  return "$rc"
}

log_retired_inputs() {
  local var
  for var in PUBLIC_ENDPOINT PRIVATE_ENDPOINT PUBLIC_TOKEN_SECRET PRIVATE_TOKEN_SECRET PRIVATE_ACCESS_ID_SECRET PRIVATE_ACCESS_KEY_SECRET; do
    var="PAGES_PUBLISH_$var"
    [[ -n "${!var+set}" ]] &&
      log "WARN $var is set but ignored; pages-publish reads its config from Key Vault secret pages-publish-config"
  done
  return 0
}

install_pinned_gh_extension_file() {
  local repo="$1" version="$2" src="$3" sha256="$4" ext_root="${5:-${XDG_DATA_HOME:-$HOME/.local/share}/gh/extensions}"
  local owner="${repo%%/*}" name="${repo#*/}" dir bin stage_dir backup_dir
  [[ -n "$owner" && -n "$name" && "$owner/$name" == "$repo" ]] || return 2
  [[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || return 2
  printf '%s  %s\n' "$sha256" "$src" | sha256sum --check --strict >/dev/null 2>&1 || return 1
  dir="$ext_root/$name"
  bin="$dir/$name"
  mkdir -p "$ext_root" || return 1
  stage_dir="$(mktemp -d "$ext_root/.$name.install.XXXXXX")" || return 1
  if ! cp "$src" "$stage_dir/$name" ||
    ! chmod 0755 "$stage_dir/$name" ||
    ! printf 'owner: %s\nname: %s\nhost: github.com\ntag: v%s\nispinned: true\npath: %s\n' \
      "$owner" "$name" "$version" "$bin" >"$stage_dir/manifest.yml"; then
    rm -rf "$stage_dir" 2>/dev/null
    return 1
  fi
  if [[ -e "$dir" ]]; then
    backup_dir="$ext_root/.$name.prev.$$"
    rm -rf "$backup_dir" 2>/dev/null
    if ! mv "$dir" "$backup_dir"; then
      rm -rf "$stage_dir" 2>/dev/null
      return 1
    fi
    if ! mv "$stage_dir" "$dir"; then
      mv "$backup_dir" "$dir" 2>/dev/null || true
      rm -rf "$stage_dir" 2>/dev/null
      return 1
    fi
    rm -rf "$backup_dir" 2>/dev/null
    return 0
  fi
  if ! mv "$stage_dir" "$dir"; then
    rm -rf "$stage_dir" 2>/dev/null
    return 1
  fi
  return 0
}

record_degraded_tool() {
  local tool="$1" reason="$2"
  [[ -n "${DEGRADED_EVENTS:-}" ]] || return 0
  tool="${tool//$'\t'/ }"
  tool="${tool//$'\n'/ }"
  tool="${tool//$'\r'/ }"
  reason="${reason//$'\t'/ }"
  reason="${reason//$'\n'/ }"
  reason="${reason//$'\r'/ }"
  if ! printf '%s\t%s\n' "$tool" "$reason" >>"$DEGRADED_EVENTS" 2>/dev/null; then
    log "WARN degraded-events: failed to append $tool ($reason) to $DEGRADED_EVENTS"
  fi
}
json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\n'/\\n}"
  printf '%s' "$s"
}
write_status_json() {
  local events_file="$1" completed_at="$2" dest="$3" tmp="$3.tmp.$$"
  local count=0 status='ok' first=1 i tool reason
  local -a tools=() reasons=()
  if [[ -z "$events_file" || ! -f "$events_file" || ! -r "$events_file" ]]; then
    status='unknown'
    tools+=('setup-status')
    reasons+=('degraded-tool events file missing or unreadable')
  else
    while IFS=$'\t' read -r tool reason; do
      [[ -n "$tool" ]] || continue
      tools+=("$tool")
      reasons+=("$reason")
    done <"$events_file"
    ((${#tools[@]} == 0)) || status='degraded'
  fi
  count="${#tools[@]}"
  {
    printf '{\n'
    printf '  "schemaVersion": 1,\n'
    printf '  "scriptVersion": "%s",\n' "$(json_escape "$SCRIPT_VERSION")"
    printf '  "completedAt": "%s",\n' "$(json_escape "$completed_at")"
    printf '  "logPath": "%s",\n' "$(json_escape "$SETUP_LOG")"
    printf '  "status": "%s",\n' "$status"
    printf '  "degradedCount": %s,\n' "$count"
    printf '  "degradedTools": ['
    for i in "${!tools[@]}"; do
      if ((first)); then
        printf '\n'
        first=0
      else
        printf ',\n'
      fi
      printf '    {"tool": "%s", "reason": "%s"}' \
        "$(json_escape "${tools[i]}")" "$(json_escape "${reasons[i]}")"
    done
    ((count == 0)) || printf '\n  '
    printf ']\n}\n'
  } >"$tmp" 2>/dev/null && mv -f "$tmp" "$dest" 2>/dev/null && return 0
  rm -f "$tmp" 2>/dev/null
  return 1
}

report_hook_gap() {
  log "WARN $1"
  printf 'cloud setup: %s. Cause: %s\n' "$1" "$SETUP_LOG" >&2
}
report_hook_tool() {
  local tool="$1" status="$2"
  if ((status == 0)); then
    log "$tool installed for the git hooks"
  elif ((status == NO_PINNED_BUILD)); then
    record_degraded_tool "$tool" "$tool has no pinned build for Linux $(linux_arch)"
    report_hook_gap "$tool was not installed, because it has no pinned build for Linux $(linux_arch). Fix: commit files that need it on an amd64 machine. Not a fix: skipping the hook that needs it"
  elif [[ "$tool" == lefthook ]]; then
    record_degraded_tool "$tool" 'lefthook was not installed, so no git hook runs'
    report_hook_gap "lefthook was not installed, so no git hook runs. Fix: run '$(lefthook_install_command)', then 'lefthook install' in the checkout. Not a fix: committing without the hooks"
  else
    record_degraded_tool "$tool" "$tool was not installed"
    report_hook_gap "$tool was not installed. Fix: the git hook that needs it says how to install it. Not a fix: skipping that hook"
  fi
}
hook_tool_seconds_left() {
  local left=$((HOOK_TOOLS_DEADLINE_SECONDS - SECONDS))
  printf '%s\n' "$((left > 0 ? left : 1))"
}

action_default() {
  awk -v input="  $2:" '
    /^[^ ]/ { in_inputs = ($0 == "inputs:") }
    in_inputs && /^  [^ ]/ { wanted = ($0 == input) }
    in_inputs && wanted && /^    default: / { gsub(/[\047"]/, "", $2); print $2; exit }
  ' "$1"
}
action_env() {
  sed -n -E "s/^[[:space:]]+$2:[[:space:]]*['\"]?([^'\"#[:space:]]+)['\"]?.*\$/\1/p" "$1" | head -n 1
}
linux_install_env() {
  local action="$1" name="$2" version="$3"
  sed -n -E "s/^        $name: //p" "$action" | head -n 1 |
    sed -E "s/\\$\{\{ inputs\.version \}\}/$version/g; s/\\$\{\{ runner\.os == 'Windows' && '[^']*' \|\| '([^']*)' \}\}/\1/g"
}
quoted_pin() {
  sed -n -E "s#^.*[ \"]$2\"?( =|:) \"([0-9][0-9.]*)\".*\$#\2#p" "$1" | head -n 1
}
json_pin() { jq -er ".$2" "$1"; }
linux_arch() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64) echo amd64 ;;
    aarch64 | arm64) echo arm64 ;;
    *) printf '%s\n' "$machine" ;;
  esac
}
lefthook_install_command() {
  local version
  version="$(quoted_pin "$HOOK_NPM_DIR/package.json" lefthook 2>/dev/null)"
  printf 'npm install --global lefthook%s\n' "${version:+@$version}"
}
replaceable_bin_dir() {
  local found
  if found="$(type -P "$1")"; then
    printf '%s\n' "${found%/*}"
  else
    printf '%s\n' "$HOOK_BIN_DIR"
  fi
}

install_release_binary() {
  local tool="$1" installer="$2" work="$3" runner_arch=X64
  if [[ "$(linux_arch)" == arm64 ]]; then
    runner_arch=ARM64
    [[ -z "${URL:-}" || -n "${URL_ARM64:-}" ]] || return "$NO_PINNED_BUILD"
  fi
  RUNNER_TEMP="$work" GITHUB_PATH="$work/github-path" RUNNER_OS=Linux RUNNER_ARCH="$runner_arch" BIN="$tool" \
    timeout "$(hook_tool_seconds_left)" bash "$installer" >>"$LOG" 2>&1 || return 1
  install -m 0755 "$work/ci-workflows/bin/$tool" "$HOOK_BIN_DIR/$tool" 2>>"$LOG"
}
install_ci_release_tool() {
  local tool="$1" installer="$2" work="$3" folder="${4:-$1}" version
  local action="$work/$tool.yml"
  fetch_to "$CI_WORKFLOWS_RAW/.github/actions/$folder/action.yml" "$action" || return 1
  version="$(action_default "$action" version)"
  SHA256="$(action_default "$action" sha256)" \
  URL="$(linux_install_env "$action" URL "$version")" \
  SHA256_ARM64="$(linux_install_env "$action" SHA256_ARM64 "$version")" \
  URL_ARM64="$(linux_install_env "$action" URL_ARM64 "$version")" \
  ARCHIVE_MEMBER="$(linux_install_env "$action" ARCHIVE_MEMBER "$version")" \
  ARCHIVE_MEMBER_ARM64="$(linux_install_env "$action" ARCHIVE_MEMBER_ARM64 "$version")" \
  VERSION_CMD="$(linux_install_env "$action" VERSION_CMD "$version")" \
    install_release_binary "$tool" "$installer" "$work"
}
install_osv_scanner() {
  local installer="$1" work="$2" pin="$2/osv-scanner-pin.json" version release
  fetch_to "$CI_WORKFLOWS_RAW/.github/osv-scanner-pin.json" "$pin" || return 1
  version="$(json_pin "$pin" version)" || return 1
  release="https://github.com/google/osv-scanner/releases/download/v$version"
  SHA256="$(json_pin "$pin" binary.sha256)" \
  URL="$release/$(json_pin "$pin" binary.asset)" \
  SHA256_ARM64="$(json_pin "$pin" binaryArm64.sha256)" \
  URL_ARM64="$release/$(json_pin "$pin" binaryArm64.asset)" \
    install_release_binary osv-scanner "$installer" "$work"
}
GH_VERSION='2.108.0'
GH_SHA256='09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e'
GH_SHA256_ARM64='46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02'
install_gh() {
  local release="https://github.com/cli/cli/releases/download/v$GH_VERSION"
  SHA256="$GH_SHA256" \
    URL="$release/gh_${GH_VERSION}_linux_amd64.tar.gz" \
    ARCHIVE_MEMBER="gh_${GH_VERSION}_linux_amd64/bin/gh" \
    SHA256_ARM64="$GH_SHA256_ARM64" \
    URL_ARM64="$release/gh_${GH_VERSION}_linux_arm64.tar.gz" \
    ARCHIVE_MEMBER_ARM64="gh_${GH_VERSION}_linux_arm64/bin/gh" \
    install_release_binary gh "$1" "$2"
}
install_sqruff() {
  local installer="$1/actions/check-static-analysis/install-sqruff.sh"
  mkdir -p "${installer%/*}" &&
    fetch_to "$CI_WORKFLOWS_RAW/.github/actions/check-static-analysis/install-sqruff.sh" "$installer" &&
    install_release_binary sqruff "$installer" "$1"
}
install_hadolint() {
  local work="$1" installer="$1/install-hadolint.sh"
  fetch_to "$CI_WORKFLOWS_RAW/.github/actions/check-static-analysis/install-hadolint.sh" "$installer" || return 1
  RUNNER_TEMP="$work" GITHUB_PATH="$work/github-path" \
    timeout "$(hook_tool_seconds_left)" bash "$installer" >>"$LOG" 2>&1 || return 1
  install -m 0755 "$work/ci-workflows/hadolint/hadolint" "$HOOK_BIN_DIR/hadolint" 2>>"$LOG"
}
install_golangci_lint() {
  local folder="$1/actions/install-golangci-lint" action="$1/actions/install-golangci-lint/action.yml"
  mkdir -p "$folder" &&
    fetch_to "$CI_WORKFLOWS_RAW/.github/actions/install-golangci-lint/action.yml" "$action" &&
    fetch_to "$CI_WORKFLOWS_RAW/.github/actions/install-golangci-lint/install-linux.sh" "$folder/install-linux.sh" || return 1
  GOLANGCI_LINT_VERSION="$(action_default "$action" version)" \
  GOLANGCI_LINT_SHA256="$(action_default "$action" sha256)" \
  GOLANGCI_LINT_SHA256_ARM64="$(action_default "$action" sha256-arm64)" \
  GITHUB_OUTPUT="$1/github-output" \
    install_release_binary golangci-lint "$folder/install-linux.sh" "$1"
}
install_lua_tools() {
  local installer="$1" work="$2" action="$2/check-lua.yml" version sha
  if ! fetch_to "$CI_WORKFLOWS_RAW/.github/actions/check-lua/action.yml" "$action"; then
    report_hook_tool stylua 1
    report_hook_tool selene 1
    return 1
  fi
  version="$(action_env "$action" STYLUA_VERSION)"
  sha="$(action_env "$action" STYLUA_SHA256)"
  SHA256="$sha" \
    URL="https://github.com/JohnnyMorganz/StyLua/releases/download/v$version/stylua-linux-x86_64.zip" \
    ARCHIVE_MEMBER=stylua \
    install_release_binary stylua "$installer" "$work"
  report_hook_tool stylua "$?"
  version="$(action_env "$action" SELENE_VERSION)"
  sha="$(action_env "$action" SELENE_SHA256)"
  SHA256="$sha" \
    URL="https://github.com/Kampfkarren/selene/releases/download/$version/selene-light-$version-linux.zip" \
    ARCHIVE_MEMBER=selene \
    install_release_binary selene "$installer" "$work"
  report_hook_tool selene "$?"
}
install_ci_release_tools() {
  local work tool shared script
  if ! work="$(mktemp -d)"; then
    log 'WARN ci-release-tools: mktemp -d failed'
    record_degraded_tool 'ci-release-tools' 'mktemp -d failed'
    return 1
  fi
  shared="$work/actions/_shared"
  mkdir -p "$shared"
  for script in install-release.sh download-verified.sh; do
    fetch_to "$CI_WORKFLOWS_RAW/.github/actions/_shared/$script" "$shared/$script"
  done
  for tool in "${CI_RELEASE_TOOLS[@]}"; do
    (
      install_ci_release_tool "$tool" "$shared/install-release.sh" "$work"
      report_hook_tool "$tool" "$?"
    ) &
  done
  (
    install_ci_release_tool lychee "$shared/install-release.sh" "$work" install-lychee
    report_hook_tool lychee "$?"
  ) &
  (
    install_osv_scanner "$shared/install-release.sh" "$work"
    report_hook_tool osv-scanner "$?"
  ) &
  (
    install_gh "$shared/install-release.sh" "$work"
    report_hook_tool gh "$?"
  ) &
  (
    install_sqruff "$work"
    report_hook_tool sqruff "$?"
  ) &
  (
    install_golangci_lint "$work"
    report_hook_tool golangci-lint "$?"
  ) &
  (
    install_hadolint "$work"
    report_hook_tool hadolint "$?"
  ) &
  (
    install_lua_tools "$shared/install-release.sh" "$work"
  ) &
  wait
  rm -rf "$work"
}

run_npm_for_hooks() {
  timeout "$(hook_tool_seconds_left)" npm "$@" --prefix "$HOOK_NPM_DIR" --ignore-scripts --no-audit --no-fund >>"$LOG" 2>&1
}
link_npm_hook_tool() {
  local installed="$HOOK_NPM_DIR/node_modules/.bin/$1"
  [[ -x "$installed" ]] && ln -sfn "$installed" "$HOOK_BIN_DIR/$1" 2>>"$LOG"
}
install_locked_npm_hook_tools() {
  mkdir -p "$HOOK_NPM_DIR" 2>>"$LOG" &&
    fetch_standards_file package.json "$HOOK_NPM_DIR/package.json" &&
    fetch_standards_file package-lock.json "$HOOK_NPM_DIR/package-lock.json" &&
    run_npm_for_hooks ci
}
install_npm_hook_tools() {
  local tool status
  install_locked_npm_hook_tools
  status=$?
  for tool in lefthook markdownlint-cli2 biome ast-grep knip; do
    ((status == 0)) && link_npm_hook_tool "$tool"
    report_hook_tool "$tool" "$?"
  done
}
install_hashed_python_tool() {
  local tool="$1" requirements="$2" tool_env="$HOOK_PYTHON_DIR/$1" command status=0
  local -a commands=("${@:3}")
  UV_VENV_CLEAR=1 timeout "$(hook_tool_seconds_left)" uv venv --no-config --python python3 "$tool_env" >>"$LOG" 2>&1 &&
    timeout "$(hook_tool_seconds_left)" uv pip install --no-config --python "$tool_env" \
      --only-binary :all: --require-hashes --requirement "$requirements" >>"$LOG" 2>&1 || return 1
  for command in "${commands[@]:-$tool}"; do
    [[ -x "$tool_env/bin/$command" ]] &&
      ln -sfn "$tool_env/bin/$command" "$(replaceable_bin_dir "$command")/$command" 2>>"$LOG" && continue
    if [[ "$command" == "$tool" ]]; then status=1; else report_hook_tool "$command" 1; fi
  done
  return "$status"
}
install_uv_tool() {
  local package="$1" version="$2" command="$3"
  UV_TOOL_BIN_DIR="$(replaceable_bin_dir "$command")" timeout "$(hook_tool_seconds_left)" \
    uv tool install --force "$package==$version" >>"$LOG" 2>&1
}
install_uv_hook_tool() {
  local tool="$1" pin_url="$2" pin_reader="$3" pin_name="$4" pin_file="$5" http_status version
  local -a commands=("${@:6}")
  if http_status="$(fetch_printing_status "${pin_url%/*}/$tool-requirements.txt" "$pin_file")"; then
    install_hashed_python_tool "$tool" "$pin_file" "${commands[@]}"
    return
  fi
  [[ "$http_status" == 404 ]] || return 1
  fetch_to "$pin_url" "$pin_file" || return 1
  version="$("$pin_reader" "$pin_file" "$pin_name")"
  [[ -n "$version" ]] || return 1
  install_uv_tool "$tool" "$version" "${commands[0]:-$tool}"
}
install_check_jsonschema() {
  fetch_to "$CI_WORKFLOWS_RAW/.github/actions/check-jsonschema/requirements.txt" "$1" &&
    install_hashed_python_tool check-jsonschema "$1"
}
install_pygments() {
  fetch_standards_file components/lefthook/comment-lint/requirements.txt "$1" || return 1
  PIP_BREAK_SYSTEM_PACKAGES=1 timeout "$(hook_tool_seconds_left)" python3 -I -m pip install --ignore-installed --require-hashes \
    --requirement "$1" >>"$LOG" 2>&1
}
install_registry_hook_tools() {
  local work
  if ! work="$(mktemp -d)"; then
    log 'WARN registry-hook-tools: mktemp -d failed'
    record_degraded_tool 'registry-hook-tools' 'mktemp -d failed'
    return 1
  fi
  install_npm_hook_tools &
  (
    install_uv_hook_tool ruff "$CI_WORKFLOWS_RAW/.github/actions/ruff/action.yml" action_default version "$work/ruff.yml"
    report_hook_tool ruff "$?"
  ) &
  (
    install_uv_hook_tool yamllint "$CI_STATIC_ANALYSIS_TOOLS/yamllint.mjs" quoted_pin PINNED_YAMLLINT_VERSION "$work/yamllint.mjs"
    report_hook_tool yamllint "$?"
  ) &
  (
    install_uv_hook_tool tombi "$CI_STATIC_ANALYSIS_TOOLS/tombi.mjs" quoted_pin PINNED_TOMBI_VERSION "$work/tombi.mjs"
    report_hook_tool tombi "$?"
  ) &
  (
    install_uv_hook_tool ty "$CI_STATIC_ANALYSIS_TOOLS/ty.mjs" quoted_pin PINNED_TY_VERSION "$work/ty.mjs"
    report_hook_tool ty "$?"
  ) &
  (
    install_uv_hook_tool complexipy "$CI_STATIC_ANALYSIS_TOOLS/complexipy.mjs" quoted_pin PINNED_COMPLEXIPY_VERSION "$work/complexipy.mjs"
    report_hook_tool complexipy "$?"
  ) &
  (
    install_uv_hook_tool gdtoolkit "$CI_STATIC_ANALYSIS_TOOLS/gdscript.mjs" quoted_pin PINNED_GDTOOLKIT_VERSION "$work/gdscript.mjs" gdlint gdformat
    report_hook_tool gdtoolkit "$?"
  ) &
  (
    install_check_jsonschema "$work/check-jsonschema.txt"
    report_hook_tool check-jsonschema "$?"
  ) &
  (
    install_pygments "$work/requirements.txt"
    report_hook_tool pygments "$?"
  ) &
  wait
  rm -rf "$work"
}

run_apt() { timeout "$(hook_tool_seconds_left)" apt-get "$@"; }
install_missing_packages() {
  local entry
  local -a packages=()
  for entry in "$@"; do
    command -v "${entry%%:*}" >/dev/null 2>&1 || packages+=("${entry#*:}")
  done
  if ((${#packages[@]} > 0)); then
    { run_apt update -y && run_apt install -y --no-install-recommends "${packages[@]}"; } >>"$LOG" 2>&1
  fi
  for entry in "$@"; do
    command -v "${entry%%:*}" >/dev/null 2>&1
    report_hook_tool "${entry%%:*}" "$?"
  done
}
install_apt_hook_tools() { install_missing_packages gawk systemd-analyze:systemd; }
install_psscriptanalyzer() {
  local action version status=1
  action="$(scratch_file psscriptanalyzer-action)"
  if fetch_to "$CI_WORKFLOWS_RAW/.github/actions/psscriptanalyzer/action.yml" "$action"; then
    version="$(action_default "$action" analyzer-version)"
    [[ "$version" =~ ^[0-9]+(\.[0-9]+)+$ ]] &&
      timeout "$(hook_tool_seconds_left)" pwsh -NoProfile -NonInteractive -Command \
        "Install-PSResource PSScriptAnalyzer -Version $version -Scope AllUsers -TrustRepository" >>"$LOG" 2>&1
    status=$?
  fi
  rm -f "$action"
  report_hook_tool PSScriptAnalyzer "$status"
}

has_every_hook_remote() {
  local checkout="$1" declared fetched=("$1"/.git/info/lefthook-remotes/*/.git)
  declared="$(grep -cE '^[[:space:]-]*git_url:' "$checkout/lefthook.yml")"
  [[ "$declared" -eq 0 || (-e "${fetched[0]}" && "${#fetched[@]}" -ge "$declared") ]]
}
install_checkout_hooks() {
  local checkout="$1"
  if [[ ! -f "$checkout/lefthook.yml" ]]; then
    log "git hooks: $checkout has no lefthook.yml"
  elif ! command -v lefthook >/dev/null 2>&1; then
    log "WARN git hooks: lefthook is missing, so $checkout has none"
    record_degraded_tool "git-hooks:$checkout" 'lefthook is missing'
  elif (cd "$checkout" && timeout 60 lefthook install) >>"$LOG" 2>&1 && has_every_hook_remote "$checkout"; then
    log "git hooks installed in $checkout"
  else
    record_degraded_tool "git-hooks:$checkout" "git hooks were not installed completely in $checkout"
    report_hook_gap "the git hooks were not installed completely in $checkout. Fix: correct the cause, then run 'lefthook install' there. Not a fix: committing without the hooks"
  fi
}
install_hooks_in_checkouts() {
  local checkout
  while IFS= read -r checkout; do
    install_checkout_hooks "$checkout" &
  done < <(printf '%s\n' "$@" | sort -u | sed '/^$/d')
  wait
}

GH_EXTENSION_PINS=(
  'github/gh-stack|0.3.0|linux-amd64|957e822cfa7e435cd84a297cd96c419b58e51e3ac58be249762c24bd9e45099b|linux-arm64|803ec91eeba9b2ac38827e299a79830fe75ca7284f0c28d60e6a2704bb34ed13'
  'github/gh-actions-lock|0.5.1|linux-amd64|94009f287cfcc046ff371824824c203a8a44c981ca2dac344052744897c29c3a|linux-arm64|b51f0ba96784950bf945272c7e0d3f9fb4c53d378b37070f8eb6cdbe71b190a8'
  'github/gh-pr-artifact|0.5.1|linux-amd64|36d2307fb991d3752eb6c87ccfde1911288eb20faa1062cfdc5dc1a62990e126|linux-arm64|f4baf31594981adeaeb0e0dabeb606382feb15697ee1dbe72c29ea3105227d21'
  'melodic-software/gh-preflight|0.19.0|linux-amd64|858b514131b690832c107548f3f5eeb196fa636e31c4b709d4fb98a2b47e8aa0|linux-arm64|ff6573aec6f47df2cd256d8656c8f8f7111b966dd7cdeab1e2080804d22b097b'
)
install_pinned_gh_extensions() {
  local only="${1:-}" spec ext_repo ext_ver ext_assets ext_asset ext_sha ext_tmp
  ext_asset="linux-$(linux_arch)"
  for spec in "${GH_EXTENSION_PINS[@]}"; do
    IFS='|' read -r ext_repo ext_ver ext_assets <<<"$spec"
    [[ -z "$only" || "$only" == "$ext_repo" ]] || continue
    if [[ "|$ext_assets" != *"|$ext_asset|"* ]]; then
      log "WARN gh extension $ext_repo skipped: no pinned asset $ext_asset"
      record_degraded_tool "$ext_repo" "no pinned asset $ext_asset"
      continue
    fi
    ext_sha="${ext_assets#*"$ext_asset|"}"
    ext_sha="${ext_sha%%|*}"
    ext_tmp="/tmp/${ext_repo#*/}.bin"
    if ! download_release "https://github.com/${ext_repo}/releases/download/v${ext_ver}/${ext_asset}" "$ext_tmp"; then
      log "WARN gh extension $ext_repo v$ext_ver download failed"
      record_degraded_tool "$ext_repo" "v$ext_ver download failed"
    elif ! install_pinned_gh_extension_file "$ext_repo" "$ext_ver" "$ext_tmp" "$ext_sha" >>"$LOG" 2>&1; then
      log "WARN gh extension $ext_repo v$ext_ver checksum or install failed; refusing to install"
      record_degraded_tool "$ext_repo" "v$ext_ver checksum or install failed"
    else
      log "gh extension $ext_repo v$ext_ver installed"
    fi
    rm -f "$ext_tmp" 2>/dev/null
  done
}

if [[ "${MELODIC_SETUP_LIBONLY:-}" == 1 ]]; then
  return 0
fi

if ! touch "$LOG" 2>/dev/null; then
  LOG='/tmp/melodic-env-setup.log'
  SETUP_LOG="$LOG"
fi

export DEBIAN_FRONTEND=noninteractive
rm -f "$STAMP" "$STAMP_FALLBACK" "$STATUS_JSON" "$STATUS_JSON_FALLBACK" 2>/dev/null
DEGRADED_EVENTS="$(scratch_file env-degraded)"
: >"$DEGRADED_EVENTS" 2>/dev/null || true
log "start version=$SCRIPT_VERSION"
log_retired_inputs

checkout_base='/home'
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT=''
if [[ -n "$REPO_ROOT" && "$REPO_ROOT" != "$checkout_base"/* ]]; then
  log "repo root candidate $REPO_ROOT (git rev-parse, PWD=$PWD) is outside $checkout_base; distrusted, probing instead"
  REPO_ROOT=''
fi
candidates=()
for d in "$checkout_base"/*/*/.git; do
  [[ -e "$d" ]] && candidates+=("${d%/.git}")
done
if [[ -n "$REPO_ROOT" ]]; then
  log "repo root resolved to $REPO_ROOT (git rev-parse, PWD=$PWD)"
elif [[ ${#candidates[@]} -eq 1 ]]; then
  REPO_ROOT="${candidates[0]}"
  log "repo root resolved to $REPO_ROOT (probed $checkout_base; PWD=$PWD is not a checkout)"
elif [[ ${#candidates[@]} -eq 0 ]]; then
  log "WARN repo root unresolved: PWD=$PWD is not a checkout and $checkout_base holds none"
else
  log "WARN repo root unresolved: multiple checkouts under $checkout_base (${candidates[*]}); PWD=$PWD"
fi

DOTNET_FALLBACK_VERSIONS='11.0.101'
NODE_FALLBACK_VERSION='24.24.0'
dotnet_versions="$DOTNET_FALLBACK_VERSIONS"
if [[ -n "$REPO_ROOT" && -f "$REPO_ROOT/global.json" ]]; then
  if ! command -v jq >/dev/null 2>&1; then
    log 'dotnet pin: jq unavailable to read repo global.json; using fleet fallback'
  else
    repo_sdk="$(jq -r '.sdk.version // empty' "$REPO_ROOT/global.json" 2>/dev/null)"
    if [[ -n "$repo_sdk" ]]; then
      dotnet_versions="$repo_sdk"
      log "dotnet pin $repo_sdk read from repo global.json"
    else
      log 'dotnet pin: repo global.json declares no sdk.version; using fleet fallback'
    fi
  fi
fi
node_version="$NODE_FALLBACK_VERSION"
if [[ -n "$REPO_ROOT" && -f "$REPO_ROOT/.node-version" ]]; then
  repo_node="$(tr -d '[:space:]' <"$REPO_ROOT/.node-version")"
  repo_node="${repo_node#v}"
  if [[ -n "$repo_node" ]]; then
    node_version="$repo_node"
    log "node pin $repo_node read from repo .node-version"
  else
    log 'node pin: repo .node-version is empty; using fleet fallback'
  fi
fi

track_a_log="$(scratch_file env-track-a)"
track_b_log="$(scratch_file env-track-b)"
track_c_log="$(scratch_file env-track-c)"
track_d_log="$(scratch_file env-track-d)"
track_e_log="$(scratch_file env-track-e)"

# PowerShell comes from packages.microsoft.com, on the default allowlist:
# https://code.claude.com/docs/en/cloud-environments#default-allowed-domains
(
  LOG="$track_a_log"
  install_pinned_gh_extensions
  install_apt_hook_tools
  ubuntu_ver="$(sed -n 's/^VERSION_ID="\{0,1\}\([0-9.]*\).*/\1/p' /etc/os-release)"
  if curl -fsSL "https://packages.microsoft.com/config/ubuntu/${ubuntu_ver}/packages-microsoft-prod.deb" \
    -o /tmp/msprod.deb >>"$LOG" 2>&1 &&
    dpkg -i /tmp/msprod.deb >>"$LOG" 2>&1 &&
    apt-get update -y >>"$LOG" 2>&1 &&
    apt-get install -y powershell >>"$LOG" 2>&1; then
    log 'powershell installed'
    install_psscriptanalyzer
  else
    log 'WARN powershell install failed'
    record_degraded_tool powershell 'powershell install failed'
    report_hook_tool PSScriptAnalyzer 1
  fi
) &

(
  LOG="$track_b_log"
  if curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh >>"$LOG" 2>&1; then
    for v in $dotnet_versions; do
      if bash /tmp/dotnet-install.sh --version "$v" --install-dir /opt/dotnet >>"$LOG" 2>&1; then
        log "dotnet $v installed"
      else
        log "WARN dotnet $v install failed"
        record_degraded_tool dotnet "dotnet $v install failed"
      fi
    done
    if ! ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet 2>>"$LOG"; then
      log 'WARN dotnet symlink failed'
      record_degraded_tool dotnet 'dotnet symlink failed'
    fi
  else
    log 'WARN dotnet-install.sh fetch failed, so .NET is missing. Fix: set the network access of the cloud environment to Full (see the cloud-environment README, Network prerequisite); if it is Full, the curl error above names the cause. Not a fix: removing the .NET pin'
    record_degraded_tool dotnet 'dotnet-install.sh fetch failed'
  fi
) &

# The VM image picks its own Node 22 and 24 patch releases, so the pin is always installed:
# https://code.claude.com/docs/en/cloud-environments#installed-tools
(
  LOG="$track_c_log"
  export NVM_DIR="${NVM_DIR:-/opt/nvm}"
  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    # The VM image picks the nvm version, and nvm releases fail under set -u: https://github.com/nvm-sh/nvm/pull/3975
    set +u
    # shellcheck source=/dev/null # nvm comes with the VM image, not this repository
    if . "$NVM_DIR/nvm.sh" &&
      nvm install "$node_version" >>"$LOG" 2>&1 &&
      nvm alias default "$node_version" >>"$LOG" 2>&1; then
      log "node $node_version installed"
    else
      log "WARN node $node_version install failed"
      record_degraded_tool node "node $node_version install failed"
    fi
  else
    log 'WARN nvm not found; node pin unavailable'
    record_degraded_tool node 'nvm not found; node pin unavailable'
  fi
) &

(
  LOG="$track_d_log"
  install_ci_release_tools
) &

(
  LOG="$track_e_log"
  install_registry_hook_tools
) &

wait

for track in "A gh + powershell|$track_a_log" \
  "B .NET SDKs|$track_b_log" "C node|$track_c_log" \
  "D git hook tools from releases|$track_d_log" "E git hook tools from npm and PyPI|$track_e_log"; do
  track_file="${track#*|}"
  printf -- '--- track %s ---\n' "${track%%|*}" >>"$LOG"
  cat "$track_file" >>"$LOG" 2>/dev/null
  rm -f "$track_file" 2>/dev/null
done

install_hooks_in_checkouts "$REPO_ROOT" ${candidates[@]+"${candidates[@]}"}

# Install only: setup script requests never get the agent proxy's secrets:
# https://code.claude.com/docs/en/cloud-environments#requests-that-never-get-the-credential
if [[ -z "${HOME:-}" ]]; then
  log 'WARN vault-exec: HOME is not set; not installed'
  record_degraded_tool vault-exec 'HOME is not set'
  record_degraded_tool pages-publish 'HOME is not set'
  record_degraded_tool agent-instructions 'HOME is not set'
  record_degraded_tool agent-settings 'HOME is not set'
else
  agent_instructions_dest="$HOME/.claude/CLAUDE.md"
  if install_agent_instructions "$agent_instructions_dest"; then
    log "agent instructions installed to $agent_instructions_dest"
  else
    log "WARN agent instructions: not installed to $agent_instructions_dest"
    record_degraded_tool agent-instructions 'download or install failed'
  fi

  agent_settings_dest="$HOME/.claude/settings.json"
  if install_agent_settings "$agent_settings_dest"; then
    log "agent settings merged into $agent_settings_dest"
  else
    log "WARN agent settings: $agent_settings_dest left as it was"
    record_degraded_tool agent-settings 'download or merge failed'
  fi

  vault_exec_dest="$HOME/.local/bin/vault-exec"
  vault_exec_file="$(scratch_file vault-exec)"
  if ! fetch_to "$VAULT_EXEC_URL" "$vault_exec_file"; then
    log 'WARN vault-exec: fetch failed; not installed this build'
    record_degraded_tool vault-exec 'fetch failed'
  elif install_vault_exec "$vault_exec_file" "$vault_exec_dest" >>"$LOG" 2>&1; then
    log "vault-exec installed to $vault_exec_dest"
  else
    log "WARN vault-exec: install refused (fetched file invalid, $vault_exec_dest is not ours, or a failed write)"
    record_degraded_tool vault-exec 'install refused'
  fi
  rm -f "$vault_exec_file" 2>/dev/null

  pages_publish_dest="$HOME/.local/bin/pages-publish"
  pages_publish_file="$(scratch_file pages-publish)"
  if fetch_to "$PAGES_PUBLISH_URL" "$pages_publish_file"; then
    install_pages_publish "$pages_publish_file" "$pages_publish_dest" >>"$LOG" 2>&1
    case $? in
      0) log "pages-publish installed to $pages_publish_dest" ;;
      2)
        log "WARN pages-publish: $pages_publish_dest is not ours; left untouched"
        record_degraded_tool pages-publish 'existing file is not ours'
        ;;
      *)
        log 'WARN pages-publish: install refused (fetched file invalid or a failed write)'
        record_degraded_tool pages-publish 'install refused'
        ;;
    esac
  else
    log 'WARN pages-publish: fetch failed; not installed this build'
    record_degraded_tool pages-publish 'fetch failed'
  fi
  rm -f "$pages_publish_file" 2>/dev/null
fi

rm -f /tmp/msprod.deb /tmp/dotnet-install.sh \
  /tmp/melodic-env-setup.sh 2>/dev/null

completed_at="$(date -u +%FT%TZ)"
if ! write_status_json "$DEGRADED_EVENTS" "$completed_at" "$STATUS_JSON"; then
  log "WARN status: $STATUS_JSON unwritable; falling back to $STATUS_JSON_FALLBACK"
  if ! write_status_json "$DEGRADED_EVENTS" "$completed_at" "$STATUS_JSON_FALLBACK"; then
    log 'WARN status: fallback status JSON write failed too'
  fi
fi
rm -f "$DEGRADED_EVENTS" 2>/dev/null

log "done version=$SCRIPT_VERSION"
stamp_content="$SCRIPT_VERSION $completed_at"
if ! printf '%s\n' "$stamp_content" >"$STAMP" 2>/dev/null; then
  log "WARN stamp: $STAMP unwritable; falling back to $STAMP_FALLBACK"
  if ! printf '%s\n' "$stamp_content" >"$STAMP_FALLBACK" 2>/dev/null; then
    log 'WARN stamp: fallback write failed too; verification will see a missing stamp'
  fi
fi
exit 0
