#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
# shellcheck source=../../components/lefthook/lib/shell-files.sh
. "$standards_root/components/lefthook/lib/shell-files.sh" || exit 1
for f in "$@"; do
  shift
  if is_shell_file "$f"; then set -- "$@" "$f"; fi
done
[ "$#" -gt 0 ] || exit 0
checks_require_tool shfmt 'https://github.com/mvdan/sh#shfmt'
exec shfmt -w -- "$@"
