#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0

hook=standards-format-js
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/biome-hook.sh
. "$standards_root/components/lefthook/lib/biome-hook.sh"

repo_config=""
fallback_config=""
if [ -f biome.json ]; then
  repo_config=biome.json
elif [ -f biome.jsonc ]; then
  repo_config=biome.jsonc
else
  exit_unless_biome_enforced "$hook"
  fallback_config="$standards_root/biome.jsonc"
fi
if [ -n "$repo_config" ] && command -v node >/dev/null 2>&1; then
  if node -e '
    const fs = require("node:fs");
    const raw = fs.readFileSync(process.argv[1], "utf8");
    const noComments = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu, (m) => (m[0] === "\"" ? m : ""));
    const cleaned = noComments.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu, (m, c) => (c || m));
    const parsed = JSON.parse(cleaned);
    process.exit(parsed && parsed.formatter && parsed.formatter.enabled === false ? 0 : 1);
  ' "$repo_config" 2>/dev/null; then
    echo "$hook: skipped, because $repo_config turns the Biome formatter off." >&2
    exit 0
  fi
fi
bin=$(find_biome "$hook") || exit 1
exec "$bin" format --write ${fallback_config:+"--config-path=$fallback_config"} --no-errors-on-unmatched "$@"
