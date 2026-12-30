#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool typos 'cargo install typos-cli --locked, or https://github.com/crate-ci/typos#install'
std_cfg="$standards_root/_typos.toml"
exec typos --force-exclude --config "$std_cfg" "$@"
