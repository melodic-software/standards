#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/worktree-reap/lib/worktree-verdicts.sh
source "$root/components/worktree-reap/lib/worktree-verdicts.sh"

yaml_parser="$root/components/worktree-reap/lib/yaml-subset.awk"
work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

repo="$work/repo"
make_repo "$repo"
publish() {
  git -C "$repo" add "$1"
  git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "$2"
  git -C "$repo" update-ref refs/remotes/origin/main HEAD
}
with_automation() {
  printf '%s\n' "$1" >"$repo/automation.json"
  publish automation.json "change automation.json"
}
assert_down() {
  lane_workspace_environment_down "$repo" "$base"
  assert_exit "$1" "$2" "$?"
}

mkdir -p "$repo/docs/conventions"
cat >"$repo/docs/conventions/source-control.yaml" <<'YAML'
standards_repository: legacy/standards
subject_pattern: '^LEGACY: .+'
worktree_regenerable_folders:
  - legacy-dist
  - legacy-cache
YAML
printf '## Workspace environment\n- down: docker compose down\n' >"$repo/docs/conventions/workspace-environment.md"
publish docs "add legacy conventions"
git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

base="$(lane_repo_base "$repo")"
lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "legacy source-control.yaml supplies worktree_regenerable_folders" \
  "--regenerable legacy-dist --regenerable legacy-cache" "${REGEN_ARGS[*]}"
assert_eq "legacy source-control.yaml supplies standards_repository" \
  "legacy/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_down "legacy workspace-environment.md down triggers skip (exit 0)" 0

with_automation '{"schemaVersion":1}'

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json without conventions falls back to source-control.yaml folders" \
  "--regenerable legacy-dist --regenerable legacy-cache" "${REGEN_ARGS[*]}"
assert_eq "automation.json without conventions falls back to source-control.yaml scalar" \
  "legacy/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_down "automation.json without conventions falls back to workspace-environment.md" 0

mkdir -p "$repo/config"
cat >"$repo/config/source-control.yaml" <<'YAML'
standards_repository: config/standards
subject_pattern: '^CONFIG: .+'
worktree_regenerable_folders:
  - config-dist
YAML
printf '## Workspace environment\n- up: docker compose up\n' >"$repo/config/workspace-environment.md"
publish config "add config/ conventions alongside legacy"

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "config/source-control.yaml wins over docs/conventions/source-control.yaml for folders" \
  "--regenerable config-dist" "${REGEN_ARGS[*]}"
assert_eq "config/source-control.yaml wins over docs/conventions/source-control.yaml for scalar" \
  "config/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_down "config/workspace-environment.md without down wins over legacy docs/conventions/workspace-environment.md" 1

git -C "$repo" rm -q docs/conventions/source-control.yaml docs/conventions/workspace-environment.md
printf '## Workspace environment\n- down: docker compose down\n' >"$repo/config/workspace-environment.md"
publish config "keep config/-only conventions"

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "config/-only source-control.yaml supplies worktree_regenerable_folders" \
  "--regenerable config-dist" "${REGEN_ARGS[*]}"
assert_eq "config/-only source-control.yaml supplies standards_repository" \
  "config/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_down "config/-only workspace-environment.md down triggers skip (exit 0)" 0

mkdir -p "$repo/custom-home"
cat >"$repo/custom-home/source-control.yaml" <<'YAML'
standards_repository: custom/standards
worktree_regenerable_folders:
  - custom-dist
YAML
publish custom-home "add custom convention home"
with_automation '{"schemaVersion":1,"conventions":{"home":"custom-home"}}'

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json conventions.home wins over config/ for folders" \
  "--regenerable custom-dist" "${REGEN_ARGS[*]}"
assert_eq "automation.json conventions.home wins over config/ for scalar" \
  "custom/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_down "bound conventions.home without workspace-environment.md does not fall back to config/" 1

git -C "$repo" rm -q custom-home/source-control.yaml
publish custom-home "remove source-control.yaml from bound custom-home"
lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "bound conventions.home without source-control.yaml does not fall back to config/ for folders" \
  "" "${REGEN_ARGS[*]}"
assert_eq "bound conventions.home without source-control.yaml does not fall back to config/ for scalar" \
  "" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"

for bad_home in '"../escape"' '"/abs/path"' '["config"]'; do
  with_automation '{"schemaVersion":1,"conventions":{"home":'"$bad_home"'}}'
  assert_down "invalid conventions.home=$bad_home keeps the worktrees (fail closed)" 0
  assert_contains "invalid conventions.home=$bad_home explains the problem" "$LANE_DOWN_WHY" "conventions.home"
  lane_regen_args "$repo" "$base" "$yaml_parser" 2>/dev/null
  assert_eq "invalid conventions.home=$bad_home does not fall back to config/ for folders" "" "${REGEN_ARGS[*]}"
done

git -C "$repo" rm -rq config
mkdir -p "$repo/docs/conventions"
cat >"$repo/docs/conventions/source-control.yaml" <<'YAML'
standards_repository: legacy/standards
subject_pattern: '^LEGACY: .+'
worktree_regenerable_folders:
  - legacy-dist
  - legacy-cache
YAML
printf '## Workspace environment\n- down: docker compose down\n' >"$repo/docs/conventions/workspace-environment.md"
publish docs "restore legacy conventions for automation override tests"
with_automation '{"schemaVersion":1}'

with_automation '{
  "schemaVersion": 1,
  "conventions": {
    "standardsRepository": "melodic-software/standards",
    "sourceControl": {
      "subjectPattern": "^AUTO: .+",
      "worktreeRegenerableFolders": ["dist", "build_out"],
      "workspaceEnvironmentDown": false
    }
  }
}'

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json worktreeRegenerableFolders wins over source-control.yaml" \
  "--regenerable dist --regenerable build_out" "${REGEN_ARGS[*]}"
assert_eq "automation.json standardsRepository wins over source-control.yaml" \
  "melodic-software/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_eq "automation.json subjectPattern wins over source-control.yaml" \
  "^AUTO: .+" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" subject_pattern)"
assert_down "automation.json workspaceEnvironmentDown=false overrides legacy workspace-environment.md" 1

git -C "$repo" rm -q docs/conventions/workspace-environment.md
with_automation '{
  "schemaVersion": 1,
  "conventions": {
    "sourceControl": {
      "worktreeRegenerableFolders": [],
      "workspaceEnvironmentDown": true
    }
  }
}'

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json empty worktreeRegenerableFolders overrides legacy yaml" "" "${REGEN_ARGS[*]}"
assert_down "automation.json workspaceEnvironmentDown=true triggers skip without workspace-environment.md" 0

flat="$work/flat"
mkdir -p "$flat/lib"
cp "$root/components/worktree-reap/lib/worktree-verdicts.sh" "$root"/components/lefthook/lib/automation-conventions{.sh,-query.jq,-query.mjs} "$flat/lib/"
cat >"$flat/caller.sh" <<'SH'
source "${BASH_SOURCE[0]%/*}/lib/worktree-verdicts.sh"
lane_workspace_environment_down "$@" && printf '%s\n' "$LANE_DOWN_WHY"
SH
bash "$flat/caller.sh" "$repo" "$base"
assert_exit "automation.json is read when the helper and its query files sit beside worktree-verdicts.sh" 0 "$?"

with_automation '{"conventions":'
assert_down "broken automation.json keeps the worktrees" 0
assert_contains "the reason names what to correct" "$LANE_DOWN_WHY" \
  "but it does not parse. Not a fix: deleting automation.json or its settings. Fix: correct its JSON"
with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":["true"]}}}'
assert_down "an unusable workspaceEnvironmentDown keeps the worktrees" 0
for value in '"docker compose down"' 1; do
  with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":'"$value"'}}}'
  assert_down "workspaceEnvironmentDown=$value keeps the worktrees" 0
  assert_contains "the reason names the values it takes" "$LANE_DOWN_WHY" "a value other than true or false"
done

no_reader="$work/no-reader"
mkdir "$no_reader"
for tool in awk git grep; do ln -s "$(command -v "$tool")" "$no_reader/$tool"; done
with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":true}}}'
PATH="$no_reader" lane_workspace_environment_down "$repo" "$base"
assert_exit "without jq and node a file that names the setting keeps the worktrees" 0 "$?"
assert_contains "the reason names the missing reader" "$LANE_DOWN_WHY" "neither jq nor node is on PATH"
assert_restore_reason() {
  local why
  why="$(bash "$flat/caller.sh" "$repo" "$base")"
  assert_exit "with its helper $1 a file that names the setting keeps the worktrees" 0 "$?"
  assert_contains "the reason names the $1 helper, its folder $2 and how to restore it" "$why" \
    "automation-conventions.sh is missing or empty in $2. Not a fix: deleting automation.json or its settings. Fix: restore it from Git or run the sync that writes it; for an installed plugin, uninstall that plugin and install it again"
}
: >"$flat/lib/automation-conventions.sh"
assert_restore_reason empty "$flat/lib"
rm "$flat/lib/automation-conventions.sh"
assert_restore_reason missing "$flat/lib"
mkdir -p "$work/lefthook/lib"
assert_restore_reason missing "$work/lefthook/lib"
cp "$root"/components/lefthook/lib/automation-conventions{.sh,-query.jq,-query.mjs} "$work/lefthook/lib/"
assert_eq "restoring the helper there clears that" "declares a Workspace environment down command" \
  "$(bash "$flat/caller.sh" "$repo" "$base")"
rm -r "$work/lefthook"
with_automation '{"schemaVersion":1}'
PATH="$no_reader" lane_workspace_environment_down "$repo" "$base"
assert_exit "without jq and node a file that does not name the setting counts as unset" 1 "$?"
bash "$flat/caller.sh" "$repo" "$base"
assert_exit "without its helper a file that does not name the setting counts as unset" 1 "$?"

for object in 'HEAD^{tree}' HEAD:automation.json; do
  rm -rf "$work/lost"
  git clone -q --bare --no-hardlinks "$repo" "$work/lost"
  lost="$(git -C "$repo" rev-parse "$object")"
  rm -f "$work/lost/objects/${lost:0:2}/${lost:2}"
  lane_workspace_environment_down "$work/lost" HEAD
  assert_exit "a clone that lacks $object keeps the worktrees" 0 "$?"
  assert_contains "the reason names the fetch" "$LANE_DOWN_WHY" "Fix: git -C $work/lost fetch --refetch origin"
  git -C "$work/lost" fetch -q --refetch origin
  lane_workspace_environment_down "$work/lost" HEAD
  assert_exit "that fetch brings $object back" 1 "$?"
done

cache_lib="$work/plugins/cache/acme-marketplace/source-control/1.2.3/scripts/lib"
mkdir -p "$cache_lib" "$work/claude-cfg"
cp "$root/components/worktree-reap/lib/worktree-verdicts.sh" "$cache_lib/"
cat >"$work/claude-cfg/settings.json" <<'JSON'
{
  "pluginConfigs": {
    "source-control@aaa-other": {
      "options": {
        "worktree_stale_days": 7,
        "worktree_trusted_owners": ["other-owner"]
      }
    },
    "source-control@acme-marketplace": {
      "options": {
        "worktree_stale_days": 21,
        "worktree_trusted_owners": ["Acme-Dev", "second-owner"]
      }
    },
    "source-control": {
      "options": {
        "worktree_stale_days": 30,
        "worktree_trusted_owners": ["bare-owner"]
      }
    }
  }
}
JSON
assert_eq "plugin cache path derives source-control@acme-marketplace over other entries via jq" "21" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_option worktree_stale_days 14' _ "$cache_lib/worktree-verdicts.sh")"
assert_eq "plugin cache path derives source-control@acme-marketplace for resolve_owner_list" "acme-dev second-owner" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_owner_list worktree_trusted_owners' _ "$cache_lib/worktree-verdicts.sh")"

no_jq="$work/no-jq"
mkdir -p "$no_jq"
for tool in bash python3; do ln -s "$(command -v "$tool")" "$no_jq/$tool"; done
assert_eq "plugin cache path derives source-control@acme-marketplace via python3 fallback without jq" "21" \
  "$(PATH="$no_jq" CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_option worktree_stale_days 14' _ "$cache_lib/worktree-verdicts.sh")"

cat >"$work/claude-cfg/settings.json" <<'JSON'
{
  "pluginConfigs": {
    "source-control@acme-marketplace": {
      "options": {
        "worktree_stale_days": 19,
        "worktree_trusted_owners": ["Fallback-Owner"]
      }
    }
  }
}
JSON
assert_eq "checkout path falls back to any source-control@* entry via jq" "19" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" resolve_option worktree_stale_days 14)"
assert_eq "checkout path falls back to any source-control@* entry via python3 without jq" "19" \
  "$(PATH="$no_jq" CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_option worktree_stale_days 14' _ "$root/components/worktree-reap/lib/worktree-verdicts.sh")"
assert_eq "checkout path falls back to any source-control@* entry for resolve_owner_list" "fallback-owner" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" resolve_owner_list worktree_trusted_owners)"

cat >"$work/claude-cfg/settings.json" <<'JSON'
{
  "pluginConfigs": {
    "source-control": {
      "options": {
        "worktree_stale_days": 25,
        "worktree_trusted_owners": ["Bare-Owner"]
      }
    }
  }
}
JSON
assert_eq "checkout path falls back to bare source-control when no source-control@* entry exists" "25" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" resolve_option worktree_stale_days 14)"
assert_eq "checkout path falls back to bare source-control for resolve_owner_list" "bare-owner" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" resolve_owner_list worktree_trusted_owners)"

cat >"$work/claude-cfg/settings.json" <<'JSON'
{
  "pluginConfigs": {
    "source-control@aaa-other": {
      "options": {
        "worktree_stale_days": 7,
        "worktree_trusted_owners": ["other-owner"]
      }
    },
    "source-control@acme-marketplace": {
      "options": {}
    }
  }
}
JSON
assert_eq "derived plugin id does not inherit resolve_owner_list from another marketplace" "" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_owner_list worktree_trusted_owners' _ "$cache_lib/worktree-verdicts.sh")"
assert_eq "derived plugin id does not inherit resolve_option from another marketplace via jq" "14" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_option worktree_stale_days 14' _ "$cache_lib/worktree-verdicts.sh")"
assert_eq "derived plugin id does not inherit resolve_option from another marketplace via python3" "14" \
  "$(PATH="$no_jq" CLAUDE_CONFIG_DIR="$work/claude-cfg" bash -c 'source "$1"; resolve_option worktree_stale_days 14' _ "$cache_lib/worktree-verdicts.sh")"
assert_eq "checkout path refuses ambiguous multi-marketplace resolve_owner_list when bare entry is absent" "" \
  "$(CLAUDE_CONFIG_DIR="$work/claude-cfg" resolve_owner_list worktree_trusted_owners)"

[[ $FAILED -eq 0 ]] || exit 1
