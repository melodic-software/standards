# shellcheck shell=bash

GIT_HOOK_BUDGET_NOT_SET=1
GIT_HOOK_BUDGET_REFUSED=2

read_repository_git_hook_budget_ms() {
  local hook="$1" variable="$2" file="$3" text="" opened closed value depth=0 index
  local -a parts=() keys=()
  { IFS= read -r -d '' text <"$file"; } 2>/dev/null
  [[ "$text" == *'"gitHookBudgetMs"'* ]] || return "$GIT_HOOK_BUDGET_NOT_SET"
  text="${text//\\\\/_}"
  text="${text//\\\"/_}"
  IFS='"' read -r -d '' -a parts <<<"$text"
  for ((index = 0; index + 2 < ${#parts[@]}; index += 2)); do
    opened="${parts[index]//[^\{\[]/}"
    closed="${parts[index]//[^\}\]]/}"
    depth=$((depth + ${#opened} - ${#closed}))
    value="${parts[index + 2]}"
    [[ "$value" =~ ^[[:space:]]*: ]] || continue
    keys[depth]="${parts[index + 1]}"
    keys[depth + 1]=""
    case "$depth:${keys[1]-}:${keys[2]-}:${keys[3]-}" in
      2:checks:gitHookBudgetMs:*)
        [[ "$value" =~ ^[[:space:]]*:[[:space:]]*\{ ]] || return "$GIT_HOOK_BUDGET_REFUSED"
        ;;
      3:checks:gitHookBudgetMs:"$hook")
        [[ "$value" =~ ^[[:space:]]*:[[:space:]]*([1-9][0-9]*)[[:space:]]*[,}] ]] || return "$GIT_HOOK_BUDGET_REFUSED"
        printf -v "$variable" '%s' "${BASH_REMATCH[1]}"
        return 0
        ;;
      *) ;;
    esac
  done
  return "$GIT_HOOK_BUDGET_NOT_SET"
}

read_git_hook_budget_ms() {
  local hook="$1" variable="$2" folder="${BASH_SOURCE[0]%/*}" text="" file status
  for file in automation.json .github/automation.json; do
    [[ -f "$file" ]] || continue
    status=0
    read_repository_git_hook_budget_ms "$hook" "$variable" "$file" || status=$?
    [[ "$status" -ne 0 ]] || return 0
    [[ "$status" -ne "$GIT_HOOK_BUDGET_REFUSED" ]] || {
      printf '%s: checks.gitHookBudgetMs["%s"] must be a whole number above 0, so the time budget of this Git hook is unknown. Fix: below checks, write "gitHookBudgetMs": { "%s": <milliseconds> }, or remove the key to use the shared default. Not a fix: a number in the script that asked for it.\n' "$file" "$hook" "$hook" >&2
      return 1
    }
    break
  done
  { IFS= read -r -d '' text <"$folder/check-defaults.json"; } 2>/dev/null
  if [[ "$text" =~ \"gitHookBudgetMs\"[[:space:]]*:[[:space:]]*\{([^{}]*)\} ]] &&
    [[ ",${BASH_REMATCH[1]}," =~ ,[[:space:]]*\""$hook"\"[[:space:]]*:[[:space:]]*([1-9][0-9]*)[[:space:]]*, ]]; then
    printf -v "$variable" '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  printf '%s/check-defaults.json is missing or has no whole number above 0 for %s in gitHookBudgetMs, so the time budget of this Git hook is unknown. Fix: git -C %q checkout HEAD -- check-defaults.json. If that does not help, correct the file in melodic-software/standards. Not a fix: a number in the script that asked for it.\n' "$folder" "$hook" "$folder" >&2
  return 1
}
