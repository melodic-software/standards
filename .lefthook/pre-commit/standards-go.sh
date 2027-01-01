#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool golangci-lint 'https://golangci-lint.run/docs/welcome/install/local/'
checks_require_tool go 'https://go.dev/dl/'
checks_require_tool node 'https://nodejs.org/en/download'
exec node "$standards_root/components/lefthook/lib/go-staged.mjs" "$@"
