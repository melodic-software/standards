# shellcheck shell=sh

directory_prefix='([^[:space:]=]*/)?'
env_option_with_value='(-u|--unset|-C|--chdir)[[:blank:]]+[^[:space:]]+'
env_argument="($env_option_with_value|-[^[:space:]]+|[^[:space:]=]+=[^[:space:]]*)[[:blank:]]+"
env_joined_split='(-[[:alpha:]]*S|--split-string=)'
env_prefix="env[[:blank:]]+($env_argument|$env_joined_split)*$directory_prefix"
shell_shebang="^#![[:blank:]]*/$directory_prefix($env_prefix)?(sh|bash|dash)([[:space:]]|\$)"
shell_directive="^#[[:blank:]]*shellcheck[[:blank:]]([^#]*[[:blank:]])?shell=(sh|bash|dash)([[:space:]]|\$)"

is_shell_first_line() {
  case "$1" in
    '#!'* | '#'*shellcheck*) printf '%s\n' "$1" | grep -qE -e "$shell_shebang" -e "$shell_directive" ;;
    *) return 1 ;;
  esac
}

is_shell_file() {
  case "${1##*/}" in
    *.sh | *.bash) return 0 ;;
    *.*) return 1 ;;
    *) ;;
  esac
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  first_line=
  IFS= read -r first_line <"$1" || :
  is_shell_first_line "$first_line"
}
