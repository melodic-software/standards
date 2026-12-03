#!/usr/bin/env bash
set -euo pipefail
dir="$(dirname -- "$0")"

if [[ "${1:-}" == 'dest-paths' && ! -d "$dir/node_modules" ]]; then
  source_root=''
  custom_manifest=0
  args=("${@:2}")
  for ((i = 0; i < ${#args[@]}; i++)); do
    case "${args[$i]}" in
      --manifest) custom_manifest=1 ;;
      --source-root)
        if ((i + 1 < ${#args[@]})); then
          source_root="${args[$((i + 1))]}"
        fi
        ;;
      *) ;;
    esac
  done
  index_root="${source_root:-$dir/..}"
  if [[ "$custom_manifest" -eq 0 && -f "$index_root/distribution/dest-paths.json" ]]; then
    exec node "$dir/dest-paths.mjs" "${@:2}"
  fi
fi

exec node "$dir/sync-manifest.mjs" "$@"
