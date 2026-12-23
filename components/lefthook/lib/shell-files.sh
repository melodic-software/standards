# shellcheck shell=sh

directory_prefix='([^[:space:]=]*/)?'
env_option_with_value='(-u|--unset|-C|--chdir)[[:blank:]]+[^[:space:]]+'
env_argument="($env_option_with_value|-[^[:space:]]+|[^[:space:]=]+=[^[:space:]]*)[[:blank:]]+"
env_joined_split='(-[[:alpha:]]*S|--split-string=)'
env_prefix="env[[:blank:]]+($env_argument|$env_joined_split)*$directory_prefix"
shell_shebang="^#![[:blank:]]*/$directory_prefix($env_prefix)?(sh|bash|dash)([[:space:]]|\$)"

is_shell_file() {
  case "${1##*/}" in
    *.sh | *.bash) return 0 ;;
    *.*) return 1 ;;
    *) ;;
  esac
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  head -n 1 <"$1" | grep -qE -- "$shell_shebang"
}
