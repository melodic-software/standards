#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool node 'https://nodejs.org/en/download' 'the literal-ban policy check'
if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
  set -- --base MERGE_HEAD --files "$@"
else
  set -- --files "$@"
fi
exec node "$standards_root/components/lefthook/lib/literal-ban-staged.mjs" \
  --root . \
  --policy "$standards_root/components/literal-ban-policy/policy.json" \
  --base HEAD "$@"
