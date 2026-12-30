#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"
# shellcheck source=components/lefthook/lib/standards-remote.sh
source "$root/components/lefthook/lib/standards-remote.sh"

command -v lefthook >/dev/null 2>&1 || skip_suite 'lefthook not installed'

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

make_standards_remote "$work/standards"

home="$work/home"
make_repo "$home"
printf 'original\n' >"$home/part.txt"
git -C "$home" add part.txt
git -C "$home" commit -qm 'part'

consumer="$work/consumer"
make_repo "$consumer"
cat >"$consumer/lefthook.yml" <<YAML
min_version: "2.0.5"
remotes:
  - git_url: $work/standards
    configs:
      - components/lefthook/default.yaml
YAML
cat >"$consumer/shared-files.json" <<JSON
{
  "homes": [
    {
      "repository": "file://$home",
      "commit": "$(git -C "$home" rev-parse HEAD)",
      "to": ".shared-files/home",
      "paths": ["part.txt"]
    }
  ]
}
JSON
printf '/.shared-files/\n' >"$consumer/.gitignore"

fetch() {
  (cd "$consumer" && lefthook run shared-files 2>&1)
}

out="$(fetch)"
assert_exit "lefthook run shared-files works in a clone without installed hooks: $out" 0 "$?"
assert_eq 'the file has the content of its home' 'original' "$(cat "$consumer/.shared-files/home/part.txt")"

printf 'edited\n' >"$consumer/.shared-files/home/part.txt"
out="$(fetch)"
assert_exit 'an edited file fails the command' 1 "$?"
assert_contains 'the edited file is named' "$out" 'part.txt'

[[ $FAILED -eq 0 ]] || exit 1
