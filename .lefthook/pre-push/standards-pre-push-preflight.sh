#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
exec bash "$standards_root/components/lefthook/lib/pre-push-preflight.sh" "$@"
