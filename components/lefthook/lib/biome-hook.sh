# shellcheck shell=sh

read_biome_policy() {
  biome_policy=unmanaged
  [ -f automation.json ] || return 0
  command -v jq >/dev/null 2>&1 || {
    echo "$hook: jq is not on PATH to read automation.json, so the organization's Biome rules were not applied. Install it: https://jqlang.org/download/" >&2
    return 0
  }
  biome_policy=$(jq -r '
    .checks.staticAnalysis as $analysis
    | ($analysis.tools.biome.mode // $analysis.mode // "enforcing") as $mode
    | if .checks.runChecks.biome == false then "unmanaged"
      elif $analysis.tools.biome.enabled == false or ($mode != "enforcing" and $mode != "auto") then "off"
      else "enforced"
      end
  ' automation.json)
  case $biome_policy in
    enforced | unmanaged | off) ;;
    *)
      echo "$hook: automation.json is empty, invalid JSON or the wrong shape, so Biome was not run. Fix: repair the file; any jq error above says where. Not a fix: deleting it." >&2
      exit 1
      ;;
  esac
}

exit_unless_biome_applies() {
  case $biome_policy in
    enforced) return ;;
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
    echo "$hook: biome is not installed (node_modules/.bin/biome or PATH). Install it: https://biomejs.dev/guides/getting-started/" >&2
    exit 1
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
  if [ -n "$repository_biome_file" ]; then
    repository_layer=", \"$repository_root/$repository_biome_file\""
    command -v node >/dev/null 2>&1 || {
      echo "$hook: node is not on PATH to read $repository_biome_file, so Biome was not run. Install it: https://nodejs.org/en/download. Not a fix: bypassing the hook." >&2
      exit 1
    }
    scanned_paths=$(node "$standards_root/components/lefthook/lib/biome-includes.mjs" "$repository_biome_file") || exit 1
  fi
  cat >"$layered_config" <<JSON || exit 1
{
  "root": true,
  "extends": ["$standards_root/components/biome/biome.json"$repository_layer],
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "files": { "includes": [$scanned_paths"!!.claude/worktrees"$(neighboring_worktrees)] }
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
  [ "$biome_policy" != enforced ] || layer_biome_config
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
