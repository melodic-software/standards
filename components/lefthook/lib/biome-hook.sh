# shellcheck shell=sh

require_node() {
  checks_require_tool node 'https://nodejs.org/en/download' "$1"
}

read_shared_biome_mode() {
  defaults_file=components/check-defaults/check-defaults.json
  shared_biome_mode=$(jq -r '.staticAnalysis | .tools.biome.mode // .mode' "$standards_root/$defaults_file")
  case $shared_biome_mode in
    auto | enforcing | advisory) ;;
    *)
      echo "$hook: $standards_root/$defaults_file is missing, invalid JSON or without a static analysis mode, so Biome was not run. Fix: git -C '$standards_root' checkout HEAD -- $defaults_file. If that does not help, correct the file in melodic-software/standards. Not a fix: editing automation.json or bypassing the hook." >&2
      exit 1
      ;;
  esac
}

read_biome_policy() {
  biome_policy=unmanaged
  [ -f automation.json ] || return 0
  checks_require_tool jq 'https://jqlang.org/download/'
  read_shared_biome_mode
  biome_policy=$(jq -r --arg shared_mode "$shared_biome_mode" '
    .checks.staticAnalysis as $analysis
    | (.checks.runChecks.biomeMode // $analysis.tools.biome.mode // $analysis.mode // $shared_mode) as $mode
    | if .checks.runChecks.biome == false then "unmanaged"
      elif $analysis.tools.biome.enabled == false or ($mode != "enforcing" and $mode != "auto") then "off"
      elif $mode == "auto" then "new-errors"
      else "enforced"
      end
  ' automation.json)
  case $biome_policy in
    enforced | new-errors | unmanaged | off) ;;
    *)
      echo "$hook: automation.json is empty, invalid JSON or the wrong shape, so Biome was not run. Fix: repair the file; any jq error above says where. Not a fix: deleting it." >&2
      exit 1
      ;;
  esac
}

exit_unless_biome_applies() {
  case $biome_policy in
    enforced | new-errors) return ;;
    off) echo "$hook: skipped, because automation.json does not enforce Biome." >&2 ;;
    *)
      [ -z "$repository_biome_file" ] || return 0
      echo "$hook: skipped, because automation.json does not enforce Biome and this repository has no biome.json or biome.jsonc." >&2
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
  standards_root=$2
  repository_biome_file=""
  if [ -f biome.json ]; then
    repository_biome_file=biome.json
  elif [ -f biome.jsonc ]; then
    repository_biome_file=biome.jsonc
  fi
  read_biome_policy
  exit_unless_biome_applies
  find_biome
  layered_config=""
  if [ "$biome_policy" = enforced ] || [ "$biome_policy" = new-errors ]; then
    layer_biome_config
  fi
}

explain_biome_config_error() {
  "$biome_bin" format ${layered_config:+"--config-path=$layered_config"} --stdin-file-path=probe.json </dev/null 2>&1 |
    grep -q 'configuration resulted in errors' || return 0
  installed_biome=$("$biome_bin" --version | sed 's/^Version: *//')
  pinned_biome=$(read_biome_pin package.json)
  organization_biome=$(read_biome_pin "$standards_root/package.json")
  if [ -n "$pinned_biome" ] && [ "$pinned_biome" != "$installed_biome" ]; then
    echo "$hook: this clone runs Biome $installed_biome, but package.json pins $pinned_biome. Run: npm ci. Not a fix: editing biome.json or bypassing the hook." >&2
  elif [ -n "$layered_config" ] && [ -n "$organization_biome" ] && [ "$organization_biome" != "$installed_biome" ]; then
    echo "$hook: this is Biome $installed_biome ($biome_bin), but the organization's rules need $organization_biome. Fix: ${pinned_biome:+pin @biomejs/biome $organization_biome in package.json, then }install Biome $organization_biome (https://biomejs.dev/guides/getting-started/). Not a fix: editing biome.json or bypassing the hook." >&2
  else
    echo "$hook: Biome $installed_biome ($biome_bin) rejects its configuration; its error is above. Fix: correct the configuration file that it names. Not a fix: deleting that file or bypassing the hook." >&2
  fi
}

read_biome_pin() {
  [ -f "$1" ] && command -v jq >/dev/null 2>&1 || return 0
  jq -r '(.devDependencies["@biomejs/biome"] // .dependencies["@biomejs/biome"] // "") | ltrimstr("^") | ltrimstr("~")' "$1"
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
