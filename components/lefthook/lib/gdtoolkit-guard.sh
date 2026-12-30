# shellcheck shell=sh

refuse_gdtoolkit_configs() {
  for entry in . "$@"; do
    case "$entry" in
      */*) dir=${entry%/*} ;;
      *) dir=. ;;
    esac
    while :; do
      for name in .gdlintrc gdlintrc .gdformatrc gdformatrc; do
        candidate=$dir/$name
        [ "$dir" != . ] || candidate=$name
        if [ -e "$candidate" ] || [ -L "$candidate" ]; then
          printf 'gdtoolkit: refused banned config %s (gdtoolkit parses config with unsafe yaml.Loader). Fix: delete %s and rely on the shared defaults.\n' "$candidate" "$candidate" >&2
          exit 1
        fi
      done
      case "$dir" in
        */*) dir=${dir%/*} ;;
        .) break ;;
        *) dir=. ;;
      esac
    done
  done
}
