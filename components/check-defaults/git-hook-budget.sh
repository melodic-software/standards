# shellcheck shell=bash

# shellcheck source=components/lefthook/lib/automation-conventions.sh
. "${BASH_SOURCE[0]%/*}/../lefthook/lib/automation-conventions.sh" || return 1

read_git_hook_budget_ms() {
  local hook="$1" variable="$2" folder="${BASH_SOURCE[0]%/*}" text="" file=automation.json override status=0
  local key="checks.gitHookBudgetMs.$hook" AUTOMATION_CONVENTIONS_DIR="$folder/../lefthook/lib"
  [[ -f "$file" ]] || file=.github/automation.json
  if [[ -e "$file" && ! -r "$file" ]]; then
    printf '%s cannot be read, so the time budget of this Git hook is unknown. Fix: chmod u+r %s. Not a fix: a number in the script that asked for it.\n' "$file" "$file" >&2
    return 1
  fi
  if automation_conventions_contains "$file" '"gitHookBudgetMs"'; then
    override="$(automation_conventions_get_positive_integer - "$key" <"$file")" || status=$?
    case "$status" in
      0)
        printf -v "$variable" '%s' "$override"
        return 0
        ;;
      1) ;;
      4 | 5)
        printf '%s: checks.gitHookBudgetMs["%s"] must be a whole number above 0, so the time budget of this Git hook is unknown. Fix: below checks, write "gitHookBudgetMs": { "%s": <milliseconds> }, or remove the key to use the default. Not a fix: a number in the script that asked for it.\n' "$file" "$hook" "$hook" >&2
        return 1
        ;;
      *)
        printf '%s %s\n' "$file" "$(automation_conventions_unread_reason "$status" "$key")" >&2
        return 1
        ;;
    esac
  fi
  { IFS= read -r -d '' text <"$folder/check-defaults.json"; } 2>/dev/null
  if [[ "$text" =~ \"gitHookBudgetMs\"[[:space:]]*:[[:space:]]*\{([^{}]*)\} ]] &&
    [[ ",${BASH_REMATCH[1]}," =~ ,[[:space:]]*\""$hook"\"[[:space:]]*:[[:space:]]*([1-9][0-9]*)[[:space:]]*, ]]; then
    printf -v "$variable" '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  printf '%s/check-defaults.json is missing or has no whole number above 0 for %s in gitHookBudgetMs, so the time budget of this Git hook is unknown. Fix: git -C %q checkout HEAD -- check-defaults.json. If that does not help, correct the file in melodic-software/standards. Not a fix: a number in the script that asked for it.\n' "$folder" "$hook" "$folder" >&2
  return 1
}
