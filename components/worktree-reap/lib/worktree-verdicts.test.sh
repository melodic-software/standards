#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/worktree-reap/lib/worktree-verdicts.sh
source "$root/components/worktree-reap/lib/worktree-verdicts.sh"

yaml_parser="$root/components/lefthook/lib/yaml-subset.awk"
work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1

repo="$work/repo"
make_repo "$repo"
mkdir -p "$repo/docs/conventions"
cat >"$repo/docs/conventions/source-control.yaml" <<'YAML'
standards_repository: legacy/standards
subject_pattern: '^LEGACY: .+'
worktree_regenerable_folders:
  - legacy-dist
  - legacy-cache
YAML
printf '## Workspace environment\n- down: docker compose down\n' >"$repo/docs/conventions/workspace-environment.md"
git -C "$repo" add docs
git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "add legacy conventions"
git -C "$repo" update-ref refs/remotes/origin/main HEAD
git -C "$repo" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

base="$(lane_repo_base "$repo")"
lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "legacy source-control.yaml supplies worktree_regenerable_folders" \
  "--regenerable legacy-dist --regenerable legacy-cache" "${REGEN_ARGS[*]}"
assert_eq "legacy source-control.yaml supplies standards_repository" \
  "legacy/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
lane_workspace_environment_down "$repo" "$base"
assert_exit "legacy workspace-environment.md down triggers skip (exit 0)" 0 "$?"

printf '{"schemaVersion":1}\n' >"$repo/automation.json"
git -C "$repo" add automation.json
git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "add automation.json without conventions"
git -C "$repo" update-ref refs/remotes/origin/main HEAD

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json without conventions falls back to source-control.yaml folders" \
  "--regenerable legacy-dist --regenerable legacy-cache" "${REGEN_ARGS[*]}"
assert_eq "automation.json without conventions falls back to source-control.yaml scalar" \
  "legacy/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
lane_workspace_environment_down "$repo" "$base"
assert_exit "automation.json without conventions falls back to workspace-environment.md" 0 "$?"

cat >"$repo/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "standardsRepository": "melodic-software/standards",
    "sourceControl": {
      "subjectPattern": "^AUTO: .+",
      "worktreeRegenerableFolders": ["dist", "build_out"],
      "workspaceEnvironmentDown": false
    }
  }
}
JSON
git -C "$repo" add automation.json
git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "add automation.json conventions"
git -C "$repo" update-ref refs/remotes/origin/main HEAD

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json worktreeRegenerableFolders wins over source-control.yaml" \
  "--regenerable dist --regenerable build_out" "${REGEN_ARGS[*]}"
assert_eq "automation.json standardsRepository wins over source-control.yaml" \
  "melodic-software/standards" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" standards_repository)"
assert_eq "automation.json subjectPattern wins over source-control.yaml" \
  "^AUTO: .+" "$(lane_conventions_scalar "$repo" "$base" "$yaml_parser" subject_pattern)"
rc_down=0
lane_workspace_environment_down "$repo" "$base" || rc_down=$?
assert_exit "automation.json workspaceEnvironmentDown=false overrides legacy workspace-environment.md" 1 "$rc_down"

cat >"$repo/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "sourceControl": {
      "worktreeRegenerableFolders": [],
      "workspaceEnvironmentDown": true
    }
  }
}
JSON
git -C "$repo" rm -q docs/conventions/workspace-environment.md
git -C "$repo" add automation.json
git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "set empty regen folders and workspaceEnvironmentDown true"
git -C "$repo" update-ref refs/remotes/origin/main HEAD

lane_regen_args "$repo" "$base" "$yaml_parser"
assert_eq "automation.json empty worktreeRegenerableFolders overrides legacy yaml" "" "${REGEN_ARGS[*]}"
lane_workspace_environment_down "$repo" "$base"
assert_exit "automation.json workspaceEnvironmentDown=true triggers skip without workspace-environment.md" 0 "$?"

flat="$work/flat"
mkdir -p "$flat/lib"
cp "$root/components/worktree-reap/lib/worktree-verdicts.sh" "$root"/components/lefthook/lib/automation-conventions{.sh,-query.jq,-query.mjs} "$flat/lib/"
cat >"$flat/caller.sh" <<'SH'
source "${BASH_SOURCE[0]%/*}/lib/worktree-verdicts.sh"
lane_workspace_environment_down "$@" && printf '%s\n' "$LANE_DOWN_WHY"
SH
bash "$flat/caller.sh" "$repo" "$base"
assert_exit "automation.json is read when the helper and its query files sit beside worktree-verdicts.sh" 0 "$?"

with_automation() {
  printf '%s\n' "$1" >"$repo/automation.json"
  git -C "$repo" add automation.json
  git -C "$repo" -c commit.gpgsign=false -c core.hooksPath= commit -qm "change automation.json"
  git -C "$repo" update-ref refs/remotes/origin/main HEAD
}
with_automation '{"conventions":'
lane_workspace_environment_down "$repo" "$base"
assert_exit "broken automation.json keeps the worktrees" 0 "$?"
assert_contains "the reason names what to correct" "$LANE_DOWN_WHY" \
  "but it does not parse. Not a fix: deleting automation.json or its settings. Fix: correct its JSON"
with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":["true"]}}}'
lane_workspace_environment_down "$repo" "$base"
assert_exit "an unusable workspaceEnvironmentDown keeps the worktrees" 0 "$?"
for value in '"docker compose down"' 1; do
  with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":'"$value"'}}}'
  lane_workspace_environment_down "$repo" "$base"
  assert_exit "workspaceEnvironmentDown=$value keeps the worktrees" 0 "$?"
  assert_contains "the reason names the values it takes" "$LANE_DOWN_WHY" "a value other than true or false"
done

no_reader="$work/no-reader"
mkdir "$no_reader"
for tool in awk git grep; do ln -s "$(command -v "$tool")" "$no_reader/$tool"; done
with_automation '{"conventions":{"sourceControl":{"workspaceEnvironmentDown":true}}}'
PATH="$no_reader" lane_workspace_environment_down "$repo" "$base"
assert_exit "without jq and node a file that names the setting keeps the worktrees" 0 "$?"
assert_contains "the reason names the missing reader" "$LANE_DOWN_WHY" "neither jq nor node is on PATH"
rm "$flat"/lib/automation-conventions*
bash "$flat/caller.sh" "$repo" "$base"
assert_exit "without its helper a file that names the setting keeps the worktrees" 0 "$?"
assert_contains "the reason names every file to copy" "$(bash "$flat/caller.sh" "$repo" "$base")" \
  "Fix: copy automation-conventions.sh and the automation-conventions-query.* files there"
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

[[ $FAILED -eq 0 ]] || exit 1
