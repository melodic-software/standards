# shellcheck shell=sh

directory_prefix='([^[:space:]=]*/)?'
env_option_with_value='(-u|--unset|-C|--chdir)[[:blank:]]+[^[:space:]]+'
env_argument="($env_option_with_value|-[^[:space:]]+|[^[:space:]=]+=[^[:space:]]*)[[:blank:]]+"
env_joined_split='(-[[:alpha:]]*S|--split-string=)'
env_prefix="env[[:blank:]]+($env_argument|$env_joined_split)*$directory_prefix"
shell_names='sh|bash|dash'
shell_shebang="^#![[:blank:]]*/$directory_prefix($env_prefix)?($shell_names)([[:space:]]|\$)"
shell_directive="^#[[:blank:]]*shellcheck[[:blank:]]([^#]*[[:blank:]])?shell=($shell_names)([[:space:]]|\$)"

# Why: Linux reads 256 bytes of a file for its shebang, and a binary can have a first line of many megabytes.
read_first_line() {
  head -c 256 | tr -d '\000' | head -n 1
}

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
  is_shell_first_line "$(read_first_line <"$1")"
}
