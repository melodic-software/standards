#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
exec sh "$standards_root/components/lefthook/guardrails/refused-text.sh" commit-msg "$@"
