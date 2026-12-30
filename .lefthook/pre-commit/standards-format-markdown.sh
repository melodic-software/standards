#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
[ "$#" -gt 0 ] || exit 0
if [ -n "$(git check-ignore --no-index -- "$@")" ]; then
  for file; do
    shift
    git check-ignore -q --no-index -- "$file" || set -- "$@" "$file"
  done
  [ "$#" -gt 0 ] || exit 0
fi
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
if [ -x node_modules/.bin/markdownlint-cli2 ]; then
  bin=node_modules/.bin/markdownlint-cli2
elif command -v markdownlint-cli2 >/dev/null 2>&1; then
  bin=markdownlint-cli2
else
  checks_missing_tool markdownlint-cli2 'npm ci if package.json lists markdownlint-cli2, otherwise npm install --global markdownlint-cli2'
fi
tracked_only_dir=$(mktemp -d) || exit 1
trap 'rm -rf -- "$tracked_only_dir"' EXIT HUP INT TERM
tracked_only="$tracked_only_dir/.markdownlint-cli2.jsonc"
sed 's/^\( *"gitignore": \)true,/\1false,/' "$standards_root/.markdownlint-cli2.jsonc" >"$tracked_only" || exit 1
"$bin" --fix --config "$tracked_only" "$@"
