#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool gawk 'sudo apt-get install gawk, brew install gawk, or Git for Windows, which holds it' 'the Awk syntax check'

list_undefined_calls() {
  LC_ALL=C gawk --sandbox --lint=invalid --pretty-print=/dev/null -f "$1" 2>&1 </dev/null |
    sed -n "s/^.*warning: function [\`'\"]\(.*\)['\"] called but never defined\$/\1/p"
}

list_tracked_definitions() {
  git -c core.quotePath=false ls-files -- '*.awk' | while IFS= read -r library; do
    [ ! -f "$library" ] || LC_ALL=C gawk --sandbox --pretty-print=/dev/stdout -f "$library" 2>/dev/null </dev/null
    echo '@namespace "awk"'
  done | LC_ALL=C gawk '
    /^@namespace / { split($2, part, "\""); prefix = part[2] == "awk" ? "" : part[2] "::" }
    /^function / { sub(/\(.*/, "", $2); print prefix $2 }'
}

status=0
definitions=
for file in "$@"; do
  if ! LC_ALL=C gawk --sandbox --pretty-print=/dev/null -f "$file" >&2 </dev/null; then
    status=1
    continue
  fi
  calls=$(list_undefined_calls "$file")
  [ -n "$calls" ] || continue
  definitions=${definitions:-$(list_tracked_definitions)}
  undefined=$(printf '%s\n' "$calls" | grep -Fxv -e "$definitions") || continue
  printf '%s\n' "$undefined" | while IFS= read -r name; do
    printf '%s: function %s is called but no tracked .awk file defines it\n' "$file" "$name" >&2
  done
  status=1
done
exit "$status"
