#!/bin/bash
# Each parallel track deliberately reassigns LOG subshell-locally to its own temp log so track output never interleaves;
# shellcheck disable=SC2030,SC2031 # the main shell's LOG is untouched by design.
# Always exit 0 and finish within ~5 minutes, or the environment is not cached:
# https://code.claude.com/docs/en/cloud-environments#script-requirements
set -u

SCRIPT_VERSION='2026-12-19.1'
STAMP='/opt/melodic-env-setup.done'
STAMP_FALLBACK='/tmp/melodic-env-setup.done'
VAULT_EXEC_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/vault-exec'
VAULT_EXEC_MARKER='# melodic-software/standards cloud-environment vault-exec'
PAGES_PUBLISH_URL='https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/pages-publish'
PAGES_PUBLISH_MARKER='# melodic-software/standards cloud-environment pages-publish'
LOG='/var/log/melodic-env-setup.log'
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >>"$LOG"; }
fetch_to() { curl -fsSL --proto '=https' --retry 2 --retry-delay 3 "$1" -o "$2" >>"$LOG" 2>&1; }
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

if [[ "${MELODIC_SETUP_LIBONLY:-}" == 1 ]]; then
  return 0
fi

if ! touch "$LOG" 2>/dev/null; then
  LOG='/tmp/melodic-env-setup.log'
fi

export DEBIAN_FRONTEND=noninteractive
rm -f "$STAMP" "$STAMP_FALLBACK" 2>/dev/null
log "start version=$SCRIPT_VERSION"
log_retired_inputs

checkout_base='/home'
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT=''
if [[ -n "$REPO_ROOT" && "$REPO_ROOT" != "$checkout_base"/* ]]; then
  log "repo root candidate $REPO_ROOT (git rev-parse, PWD=$PWD) is outside $checkout_base; distrusted, probing instead"
  REPO_ROOT=''
fi
if [[ -n "$REPO_ROOT" ]]; then
  log "repo root resolved to $REPO_ROOT (git rev-parse, PWD=$PWD)"
else
  candidates=()
  for d in "$checkout_base"/*/*/.git; do
    [[ -e "$d" ]] && candidates+=("${d%/.git}")
  done
  if [[ ${#candidates[@]} -eq 1 ]]; then
    REPO_ROOT="${candidates[0]}"
    log "repo root resolved to $REPO_ROOT (probed $checkout_base; PWD=$PWD is not a checkout)"
  elif [[ ${#candidates[@]} -eq 0 ]]; then
    log "WARN repo root unresolved: PWD=$PWD is not a checkout and $checkout_base holds none"
  else
    log "WARN repo root unresolved: multiple checkouts under $checkout_base (${candidates[*]}); PWD=$PWD"
  fi
fi

DOTNET_FALLBACK_VERSIONS='11.0.100'
NODE_FALLBACK_VERSION='24.21.0'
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

GH_VERSION='2.108.0'
GH_SHA256='09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e'
GH_TARBALL='/tmp/gh.tar.gz'
GH_EXTENSION_PINS=(
  'github/gh-stack|0.3.0|linux-amd64|957e822cfa7e435cd84a297cd96c419b58e51e3ac58be249762c24bd9e45099b'
  'github/gh-actions-lock|0.5.1|linux-amd64|94009f287cfcc046ff371824824c203a8a44c981ca2dac344052744897c29c3a'
  'github/gh-pr-artifact|0.5.1|linux-amd64|36d2307fb991d3752eb6c87ccfde1911288eb20faa1062cfdc5dc1a62990e126'
)
# shfmt publishes no checksums file: the hash is sha256sum of the linux_amd64 asset
# from https://github.com/mvdan/sh/releases.
SHFMT_VERSION='3.14.1'
SHFMT_SHA256='76e77641faa025814b77f153b29796b8e6fa2fca03e0c76a691608b86c7ea7bf'
SHFMT_ASSET='/tmp/shfmt'

track_a_log="$(scratch_file env-track-a)"
track_b_log="$(scratch_file env-track-b)"
track_c_log="$(scratch_file env-track-c)"

# PowerShell comes from packages.microsoft.com, on the default allowlist:
# https://code.claude.com/docs/en/cloud-environments#default-allowed-domains
(
  LOG="$track_a_log"
  arch="$(uname -m)"
  if [[ "$arch" != 'x86_64' ]]; then
    log "WARN gh install skipped: no pinned asset for $arch (amd64 only)"
  elif ! curl --fail --location --proto '=https' --tlsv1.2 \
    --output "$GH_TARBALL" \
    "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
    >>"$LOG" 2>&1; then
    log "WARN gh $GH_VERSION download failed"
  elif ! printf '%s  %s\n' "$GH_SHA256" "$GH_TARBALL" |
    sha256sum --check --strict >>"$LOG" 2>&1; then
    log "WARN gh $GH_VERSION checksum mismatch; refusing to install"
  elif ! tar --extract --gzip --file="$GH_TARBALL" --directory=/usr/local/bin \
    --strip-components=2 "gh_${GH_VERSION}_linux_amd64/bin/gh" >>"$LOG" 2>&1; then
    log "WARN gh $GH_VERSION extract failed"
  elif ! chmod 0755 /usr/local/bin/gh 2>>"$LOG"; then
    log "WARN gh $GH_VERSION installed but chmod failed"
  else
    log "gh $GH_VERSION installed"
  fi
  rm -f "$GH_TARBALL" 2>/dev/null
  if [[ "$arch" != 'x86_64' ]]; then
    log "WARN gh extensions skipped: no pinned assets for $arch (amd64 only)"
  else
    for spec in "${GH_EXTENSION_PINS[@]}"; do
      IFS='|' read -r ext_repo ext_ver ext_asset ext_sha <<<"$spec"
      ext_tmp="/tmp/${ext_repo#*/}.bin"
      if ! curl --fail --location --proto '=https' --tlsv1.2 \
        --output "$ext_tmp" \
        "https://github.com/${ext_repo}/releases/download/v${ext_ver}/${ext_asset}" \
        >>"$LOG" 2>&1; then
        log "WARN gh extension $ext_repo v$ext_ver download failed"
      elif ! install_pinned_gh_extension_file "$ext_repo" "$ext_ver" "$ext_tmp" "$ext_sha" >>"$LOG" 2>&1; then
        log "WARN gh extension $ext_repo v$ext_ver checksum or install failed; refusing to install"
      else
        log "gh extension $ext_repo v$ext_ver installed"
      fi
      rm -f "$ext_tmp" 2>/dev/null
    done
  fi
  if [[ "$arch" != 'x86_64' ]]; then
    log "WARN shfmt install skipped: no pinned asset for $arch (amd64 only)"
  elif ! curl --fail --location --proto '=https' --tlsv1.2 \
    --output "$SHFMT_ASSET" \
    "https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/shfmt_v${SHFMT_VERSION}_linux_amd64" \
    >>"$LOG" 2>&1; then
    log "WARN shfmt $SHFMT_VERSION download failed"
  elif ! printf '%s  %s\n' "$SHFMT_SHA256" "$SHFMT_ASSET" |
    sha256sum --check --strict >>"$LOG" 2>&1; then
    log "WARN shfmt $SHFMT_VERSION checksum mismatch; refusing to install"
  elif ! install -m 0755 "$SHFMT_ASSET" /usr/local/bin/shfmt 2>>"$LOG"; then
    log "WARN shfmt $SHFMT_VERSION install failed"
  else
    log "shfmt $SHFMT_VERSION installed"
  fi
  rm -f "$SHFMT_ASSET" 2>/dev/null
  ubuntu_ver="$(sed -n 's/^VERSION_ID="\{0,1\}\([0-9.]*\).*/\1/p' /etc/os-release)"
  if curl -fsSL "https://packages.microsoft.com/config/ubuntu/${ubuntu_ver}/packages-microsoft-prod.deb" \
    -o /tmp/msprod.deb >>"$LOG" 2>&1 &&
    dpkg -i /tmp/msprod.deb >>"$LOG" 2>&1 &&
    apt-get update -y >>"$LOG" 2>&1 &&
    apt-get install -y powershell >>"$LOG" 2>&1; then
    log 'powershell installed'
  else
    log 'WARN powershell install failed'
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
      fi
    done
    if ! ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet 2>>"$LOG"; then
      log 'WARN dotnet symlink failed'
    fi
  else
    log 'WARN dotnet-install.sh fetch failed — check the Custom allowlist (see the cloud-environment README, Network prerequisite)'
  fi
) &

# The VM image ships Node 20/21/22 only, so this is always an install:
# https://code.claude.com/docs/en/cloud-environments#installed-tools
(
  LOG="$track_c_log"
  export NVM_DIR="${NVM_DIR:-/opt/nvm}"
  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    set +u # nvm.sh reads unset vars; subshell-local, tracks A/B keep nounset
    # shellcheck disable=SC1091
    if . "$NVM_DIR/nvm.sh" &&
      nvm install "$node_version" >>"$LOG" 2>&1 &&
      nvm alias default "$node_version" >>"$LOG" 2>&1; then
      log "node $node_version installed"
    else
      log "WARN node $node_version install failed"
    fi
  else
    log 'WARN nvm not found; node pin unavailable'
  fi
) &

wait

for track in "A gh + powershell|$track_a_log" \
  "B .NET SDKs|$track_b_log" "C node|$track_c_log"; do
  track_file="${track#*|}"
  printf -- '--- track %s ---\n' "${track%%|*}" >>"$LOG"
  cat "$track_file" >>"$LOG" 2>/dev/null
  rm -f "$track_file" 2>/dev/null
done

# Install only: setup script requests never get the agent proxy's secrets:
# https://code.claude.com/docs/en/cloud-environments#requests-that-never-get-the-credential
if [[ -z "${HOME:-}" ]]; then
  log 'WARN vault-exec: HOME is not set; not installed'
else
  vault_exec_dest="$HOME/.local/bin/vault-exec"
  vault_exec_file="$(scratch_file vault-exec)"
  if ! fetch_to "$VAULT_EXEC_URL" "$vault_exec_file"; then
    log 'WARN vault-exec: fetch failed; not installed this build'
  elif install_vault_exec "$vault_exec_file" "$vault_exec_dest" >>"$LOG" 2>&1; then
    log "vault-exec installed to $vault_exec_dest"
  else
    log "WARN vault-exec: install refused (fetched file invalid, $vault_exec_dest is not ours, or a failed write)"
  fi
  rm -f "$vault_exec_file" 2>/dev/null

  pages_publish_dest="$HOME/.local/bin/pages-publish"
  pages_publish_file="$(scratch_file pages-publish)"
  if ! fetch_to "$PAGES_PUBLISH_URL" "$pages_publish_file"; then
    log 'WARN pages-publish: fetch failed; not installed this build'
  else
    install_pages_publish "$pages_publish_file" "$pages_publish_dest" >>"$LOG" 2>&1
    case $? in
      0) log "pages-publish installed to $pages_publish_dest" ;;
      2) log "WARN pages-publish: $pages_publish_dest is not ours; left untouched" ;;
      *) log 'WARN pages-publish: install refused (fetched file invalid or a failed write)' ;;
    esac
  fi
  rm -f "$pages_publish_file" 2>/dev/null
fi

rm -f /tmp/msprod.deb /tmp/dotnet-install.sh "$GH_TARBALL" \
  /tmp/melodic-env-setup.sh 2>/dev/null

log "done version=$SCRIPT_VERSION"
stamp_content="$SCRIPT_VERSION $(date -u +%FT%TZ)"
if ! printf '%s\n' "$stamp_content" >"$STAMP" 2>/dev/null; then
  log "WARN stamp: $STAMP unwritable; falling back to $STAMP_FALLBACK"
  if ! printf '%s\n' "$stamp_content" >"$STAMP_FALLBACK" 2>/dev/null; then
    log 'WARN stamp: fallback write failed too; verification will see a missing stamp'
  fi
fi
exit 0
