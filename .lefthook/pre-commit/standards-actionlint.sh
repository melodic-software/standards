#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool actionlint 'https://github.com/kjanat/actionlint/releases (rhysd/actionlint rejects syntax that our workflows use)'
# https://github.com/rhysd/actionlint/issues/763
if [ -f .github/actionlint.yaml ] || [ -f .github/actionlint.yml ]; then
  exec actionlint -oneline -shellcheck= -pyflakes= -- "$@"
fi
exec actionlint -oneline -shellcheck= -pyflakes= -config-file "$standards_root/.github/actionlint.yaml" -- "$@"
