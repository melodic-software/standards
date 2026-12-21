#!/bin/sh
# shellcheck shell=sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
biome_cfg=""
if [ -f biome.json ]; then
  biome_cfg=biome.json
elif [ -f biome.jsonc ]; then
  biome_cfg=biome.jsonc
else
  exit 0
fi
if command -v node >/dev/null 2>&1; then
  if node -e '
    const fs = require("node:fs");
    const raw = fs.readFileSync(process.argv[1], "utf8");
    const noComments = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu, (m) => (m[0] === "\"" ? m : ""));
    const cleaned = noComments.replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/gu, (m, c) => (c || m));
    const parsed = JSON.parse(cleaned);
    process.exit(parsed && parsed.formatter && parsed.formatter.enabled === false ? 0 : 1);
  ' "$biome_cfg" 2>/dev/null; then
    exit 0
  fi
fi
if [ -x node_modules/.bin/biome ]; then
  bin=node_modules/.bin/biome
elif command -v biome >/dev/null 2>&1; then
  bin=biome
else
  echo 'standards-format-js: biome is not installed (node_modules/.bin/biome or PATH). Install it: https://biomejs.dev/guides/getting-started/' >&2
  exit 1
fi
exec "$bin" format --write --no-errors-on-unmatched "$@"
