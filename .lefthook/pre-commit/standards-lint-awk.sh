#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool gawk 'sudo apt-get install gawk, brew install gawk, or Git for Windows, which holds it' 'the Awk syntax check'

status=0
for file in "$@"; do
  LC_ALL=C gawk --sandbox --pretty-print=/dev/null -f "$file" >&2 </dev/null || status=1
done
exit "$status"
