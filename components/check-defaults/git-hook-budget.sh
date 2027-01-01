# shellcheck shell=bash

read_git_hook_budget_ms() {
  local hook="$1" variable="$2" folder="${BASH_SOURCE[0]%/*}" text=""
  { IFS= read -r -d '' text <"$folder/check-defaults.json"; } 2>/dev/null
  if [[ "$text" =~ \"gitHookBudgetMs\"[[:space:]]*:[[:space:]]*\{([^{}]*)\} ]] &&
    [[ ",${BASH_REMATCH[1]}," =~ ,[[:space:]]*\""$hook"\"[[:space:]]*:[[:space:]]*([1-9][0-9]*)[[:space:]]*, ]]; then
    printf -v "$variable" '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  printf '%s/check-defaults.json is missing or has no whole number above 0 for %s in gitHookBudgetMs, so the time budget of this Git hook is unknown. Fix: git -C %q checkout HEAD -- check-defaults.json. If that does not help, correct the file in melodic-software/standards. Not a fix: a number in the script that asked for it.\n' "$folder" "$hook" "$folder" >&2
  return 1
}
