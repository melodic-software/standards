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
standards_root=${src%/.lefthook/pre-commit/*}
# shellcheck source=../../components/lefthook/lib/missing-tool.sh
. "$standards_root/components/lefthook/lib/missing-tool.sh" || exit 1
checks_require_tool zizmor 'uv tool install zizmor, or https://docs.zizmor.sh/installation/' 'the GitHub Actions security scan'

base=$standards_root/.github/zizmor.yaml
overlay=
for candidate in .github/zizmor.yaml .github/zizmor.yml zizmor.yaml zizmor.yml; do
  if [ -f "$candidate" ]; then
    overlay=$candidate
    break
  fi
done
if [ -n "$overlay" ] && grep -Eq '^  (unpinned-uses|dependabot-cooldown):' "$overlay"; then
  if [ -f .github/zizmor-local.yaml ]; then
    overlay=.github/zizmor-local.yaml
  else
    base=$overlay
    overlay=
  fi
fi
if [ -z "$overlay" ]; then
  exec zizmor --offline --no-progress --config "$base" "$@"
fi

merged=$(mktemp) || exit 1
trap 'rm -f "$merged"' EXIT HUP INT TERM
awk -f "$standards_root/components/lefthook/lib/zizmor-ignores.awk" \
  pass=overlay "$overlay" pass=base "$base" >"$merged" || exit 1
zizmor --offline --no-progress --config "$merged" "$@"
