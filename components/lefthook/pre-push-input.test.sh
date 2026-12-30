#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT
export INPUT_LOG="$work/input"
mkdir "$INPUT_LOG"

checks=(guardrails/pre-push-content guardrails/pre-push-identity lib/pre-push-preflight lib/pre-push-shellcheck)
standards="$work/standards"
make_repo "$standards"
mkdir -p "$standards/.lefthook/pre-push" "$standards/components/lefthook/"{guardrails,lib}
cp "$root"/components/lefthook/lib/{shared-hook,missing-tool}.sh "$standards/components/lefthook/lib/"
printf 'pre-push:\n  jobs:\n' >"$standards/hooks.yaml"
for check in "${checks[@]}"; do
  name="${check##*/}"
  cp "$root/.lefthook/pre-push/standards-$name.sh" "$standards/.lefthook/pre-push/"
  printf '#!/bin/sh\n{ echo started; cat; } >>"$INPUT_LOG/%s"\n' "$name" >"$standards/components/lefthook/$check.sh"
  printf '    - script: standards-%s.sh\n      runner: sh\n      use_stdin: true\n' "$name" >>"$standards/hooks.yaml"
done
git -C "$standards" branch -M main
git -C "$standards" add -A
git -C "$standards" commit -q -m 'hooks'

git init -q --bare "$work/origin.git"
push_from() {
  local repo="$1"
  printf 'remotes:\n  - git_url: %s\n    ref: main\n    configs: [hooks.yaml]\n' "$standards" >"$repo/lefthook.yml"
  rm -rf "$INPUT_LOG" && mkdir "$INPUT_LOG"
  out="$(cd "$repo" && lefthook install --force 2>&1 && git push -q "$work/origin.git" "HEAD:refs/heads/${repo##*/}" 2>&1)"
  assert_exit "a push from ${repo##*/} succeeds" 0 "$?"
  pushed="$(git -C "$repo" rev-parse HEAD)"
  for check in "${checks[@]}"; do
    name="${check##*/}"
    assert_eq "$name gets the pushed ranges in ${repo##*/}" 1 \
      "$(grep -c "$pushed" "$INPUT_LOG/$name" 2>/dev/null)"
    assert_eq "$name runs once in ${repo##*/}" 1 \
      "$(grep -c '^started$' "$INPUT_LOG/$name" 2>/dev/null)"
  done
}

consumer="$work/consumer"
make_repo "$consumer"
git -C "$consumer" commit -q --allow-empty -m 'work'
push_from "$consumer"

git clone -q "$standards" "$work/standards-itself"
push_from "$work/standards-itself"

[[ $FAILED -eq 0 ]] || exit 1
