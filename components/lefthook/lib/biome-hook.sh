# shellcheck shell=sh

require_node() {
  checks_require_tool node 'https://nodejs.org/en/download' "$1"
}

has_automation_settings() {
  for settings_file in automation.json .github/automation.json; do
    [ ! -f "$settings_file" ] || return 0
    ! git cat-file -e "HEAD:./$settings_file" 2>/dev/null || return 0
  done
  return 1
}

read_biome_policy() {
  biome_policy=unmanaged
  has_automation_settings || return 0
  require_node 'this check'
  biome_policy=$(node "$standards_root/components/lefthook/lib/biome-policy.mjs" "$hook" "$1") || exit 1
}

exit_unless_biome_applies() {
  case $biome_policy in
    enforced | new-errors) return ;;
    off) echo "$hook: skipped, because the automation.json settings do not enforce Biome." >&2 ;;
    *)
      [ -z "$repository_biome_file" ] || return 0
      echo "$hook: skipped, because the automation.json settings do not enforce Biome and this repository has no biome.json or biome.jsonc." >&2
      ;;
  esac
  exit 0
}

find_biome() {
  if [ -x node_modules/.bin/biome ]; then
    biome_bin=node_modules/.bin/biome
  elif command -v biome >/dev/null 2>&1; then
    biome_bin=biome
  else
    checks_missing_tool biome 'npm ci if package.json lists @biomejs/biome, otherwise https://biomejs.dev/guides/getting-started/'
  fi
}

neighboring_worktrees() {
  git worktree list --porcelain | sed -n 's/^worktree //p' | {
    read -r main_worktree || return 0
    while read -r worktree; do
      relative_path=${worktree#"$main_worktree"/}
      case $repository_root/ in
        "$worktree"/*) ;;
        *) [ "$relative_path" = "$worktree" ] || printf ', "!!**/%s"' "$relative_path" ;;
      esac
    done
  }
}

layer_biome_config() {
  repository_root=$(git rev-parse --show-toplevel) || exit 1
  relative_git_dir=$(git rev-parse --path-format=relative --git-dir) || exit 1
  layered_config_dir=$(mktemp -d "$relative_git_dir/biome-hook.XXXXXX") || exit 1
  trap 'rm -rf "$layered_config_dir"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  layered_config=$layered_config_dir/biome.json
  repository_layer=""
  scanned_paths='"**", '
  layer_overrides='[]'
  if [ -n "$repository_biome_file" ]; then
    repository_layer=$repository_root/$repository_biome_file
    if grep -qE '"(includes|extends)"' "$repository_biome_file" 2>/dev/null; then
      require_node 'this check'
      layer=$(node "$standards_root/components/lefthook/lib/biome-includes.mjs" "$repository_biome_file" "$layered_config_dir") || exit 1
      { read -r scanned_paths && read -r layer_overrides && read -r repository_layer; } <<LAYER || exit 1
$layer
LAYER
    fi
    repository_layer=", \"$repository_layer\""
  fi
  cat >"$layered_config" <<JSON || exit 1
{
  "root": true,
  "extends": ["$standards_root/components/biome/biome.json"$repository_layer],
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "files": { "includes": [$scanned_paths"!!.claude/worktrees"$(neighboring_worktrees)] },
  "overrides": $layer_overrides
}
JSON
}

prepare_biome() {
  hook=$1
  # Why: Biome cannot open the /c/... paths of Git for Windows, whose pwd -W prints C:/...
  standards_root=$(cd -- "$2" && { pwd -W 2>/dev/null || pwd; }) || exit 1
  repository_biome_file=""
  if [ -f biome.json ]; then
    repository_biome_file=biome.json
  elif [ -f biome.jsonc ]; then
    repository_biome_file=biome.jsonc
  fi
  read_biome_policy "${3:-commit}"
  exit_unless_biome_applies
  find_biome
  layered_config=""
  if [ "$biome_policy" = enforced ] || [ "$biome_policy" = new-errors ]; then
    layer_biome_config
  fi
}

refuse_unpinned_biome() {
  [ -f package.json ] || return 0
  require_node 'the comparison with the version in package.json'
  pinned_biome=$(read_biome_pin package.json) || exit 1
  installed_biome=$(read_biome_version) || exit 1
  ! report_unpinned_biome || exit 1
}

report_unpinned_biome() {
  [ -n "$pinned_biome" ] && [ "$pinned_biome" != "$installed_biome" ] || return 1
  echo "$hook: this clone runs Biome $installed_biome ($biome_bin), but package.json pins $pinned_biome. Run: npm ci. Not a fix: editing biome.json or the pin, or skipping this check." >&2
}

read_biome_version() {
  "$biome_bin" --version | sed 's/^Version: *//'
}

explain_biome_config_error() {
  "$biome_bin" format ${layered_config:+"--config-path=$layered_config"} --stdin-file-path=probe.json </dev/null 2>&1 |
    grep -q 'configuration resulted in errors' || return 0
  installed_biome=$(read_biome_version)
  pinned_biome=$(read_biome_pin package.json)
  organization_biome=$(read_biome_pin "$standards_root/package.json")
  if report_unpinned_biome; then
    return 0
  elif [ -n "$layered_config" ] && [ -n "$organization_biome" ] && [ "$organization_biome" != "$installed_biome" ]; then
    echo "$hook: this is Biome $installed_biome ($biome_bin), but the organization's rules need $organization_biome. Fix: ${pinned_biome:+pin @biomejs/biome $organization_biome in package.json, then }install Biome $organization_biome (https://biomejs.dev/guides/getting-started/). Not a fix: editing biome.json or bypassing the hook." >&2
  else
    echo "$hook: Biome $installed_biome ($biome_bin) rejects its configuration; its error is above. Fix: correct the configuration file that it names. Not a fix: deleting that file or bypassing the hook." >&2
  fi
}

read_biome_pin() {
  [ -f "$1" ] && command -v node >/dev/null 2>&1 || return 0
  node -p 'const { dependencies, devDependencies } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    ({ ...dependencies, ...devDependencies })["@biomejs/biome"]?.match(/^\d+\.\d+\.\d+$/)?.[0] ?? ""' "$1"
}

run_biome() {
  biome_command=$1
  shift
  "$biome_bin" "$biome_command" ${layered_config:+"--config-path=$layered_config"} --no-errors-on-unmatched "$@" && return 0
  biome_status=$?
  explain_biome_config_error
  return "$biome_status"
}

refuse_new_biome_errors() {
  complexity_layer=$1
  shift
  require_node 'the comparison with the last commit'
  BIOME_BIN="$biome_bin" BIOME_CONFIG="$layered_config" BIOME_COMPLEXITY_CONFIG="$complexity_layer" \
    node "$standards_root/components/lefthook/lib/biome-lint-staged.mjs" "$@" && return 0
  biome_status=$?
  [ "$biome_status" -eq 1 ] || explain_biome_config_error
  return "$biome_status"
}
