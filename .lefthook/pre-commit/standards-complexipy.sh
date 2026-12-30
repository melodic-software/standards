#!/bin/sh
# shellcheck source=../../components/lefthook/lib/shared-hook.sh
. "${0%[\\/].lefthook[\\/]*}/components/lefthook/lib/shared-hook.sh" || exit 1
[ "$#" -gt 0 ] || exit 0
checks_require_tool complexipy 'uv tool install complexipy, with the version that https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/check-static-analysis/tools/complexipy.mjs pins'
# shellcheck source=../../components/lefthook/lib/tool-scope.sh
. "$standards_root/components/lefthook/lib/tool-scope.sh" || exit 1
select_files_in_scope complexipy "$@"
run_complexipy() {
  xargs -0 complexipy --config "$standards_root/components/complexipy/complexipy.toml" --cache-dir "$scratch/cache" --failed --plain "$@" -- <"$in_scope"
}

# Why: with a commit that it cannot find, complexipy sees no changed function and passes.
if ! git rev-parse -q --verify HEAD >/dev/null; then
  run_complexipy
  exit "$?"
fi
if ! git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  run_complexipy --diff HEAD --staged
  exit "$?"
fi

# Why: a merge also stages what the other side wrote, so only a function that is new or worse against both sides counts.
for side in HEAD MERGE_HEAD; do
  run_complexipy --diff "$side" --staged >"$scratch/$side" 2>&1 && exit 0
  grep -E '^error:| [0-9]+$' "$scratch/$side" | sort >"$scratch/$side.failed"
  if [ ! -s "$scratch/$side.failed" ]; then
    cat "$scratch/$side"
    exit 1
  fi
done
comm -12 "$scratch/HEAD.failed" "$scratch/MERGE_HEAD.failed" >"$scratch/both.failed"
[ -s "$scratch/both.failed" ] || exit 0
cat "$scratch/both.failed"
exit 1
