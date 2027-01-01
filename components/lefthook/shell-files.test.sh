#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

remote="$work/info/lefthook-remotes/standards-main"
mkdir -p "$remote/components/lefthook" "$work/bin"
cp -R "$root/.lefthook" "$remote/"
cp -R "$root/components/lefthook/lib" "$remote/components/lefthook/"

make_repo "$work/repo"
cd "$work/repo" || exit 1

write_first_line() {
  printf '%b\n' "$2" >"$1"
  names+=("$1")
}

names=()
write_first_line env-bash '#!/usr/bin/env bash'
write_first_line env-path '#!/usr/bin/env /bin/bash'
write_first_line env-split '#!/usr/bin/env -S bash -eu'
write_first_line env-split-path '#!/usr/bin/env -S /bin/bash -e'
write_first_line env-split-joined '#!/usr/bin/env -Sbash -e'
write_first_line env-split-long '#!/usr/bin/env --split-string=bash -e'
write_first_line env-split-unset '#!/usr/bin/env -S -u LC_ALL bash'
write_first_line env-split-chdir '#!/usr/bin/env -S --chdir / bash'
write_first_line env-assignment '#!/usr/bin/env -S LC_ALL=C bash'
write_first_line posix '#!/bin/sh'
write_first_line crlf '#!/bin/sh\r'
write_first_line dash '#! /bin/dash -e'
write_first_line 'two words' '#!/bin/sh'
write_first_line -x '#!/bin/sh'
write_first_line script.sh 'no shebang'
write_first_line script.bash 'no shebang'
write_first_line directive-sh '# shellcheck shell=sh'
write_first_line directive-bash '# shellcheck shell=bash'
write_first_line directive-dash '#shellcheck shell=dash\r'
write_first_line directive-second '# shellcheck disable=SC2034 shell=bash'
mkdir -p bin.d/fixtures
write_first_line bin.d/fixtures/tool '#!/bin/sh'
shell_files=("${names[@]}")

write_first_line node-tool '#!/usr/bin/env node'
write_first_line env-node '#!/usr/bin/env -S SHELL=/bin/bash node'
write_first_line zsh-tool '#!/usr/bin/env zsh'
write_first_line python-tool '#!/usr/bin/env python3'
write_first_line directive-ksh '# shellcheck shell=ksh'
write_first_line directive-prefix '# shellcheck shell=bashful'
write_first_line directive-other '# shellcheck disable=SC2034'
write_first_line directive-comment '# shellcheck disable=SC2034 # shell=bash'
write_first_line directive-prose '# see shellcheck shell=bash'
write_first_line shebang-after-256-bytes "#!/$(printf '%0260d' 0)/bash"
write_first_line late-directive '\n# shellcheck shell=bash'
write_first_line late-shebang '\n#!/bin/sh'
write_first_line empty ''
write_first_line binary '\0001\0000\0377'
write_first_line template.tmpl '#!/bin/sh'
write_first_line notes.txt '#!/bin/sh'
ln -s env-bash linked
names+=(linked missing)

expected="$(printf '%s\n' "${shell_files[@]}")"
for pair in lint-shell:shellcheck format-shell:shfmt; do
  tool="${pair#*:}"
  cat >"$work/bin/$tool" <<SH
#!/bin/sh
while [ "\$1" != -- ]; do shift; done
shift
printf '%s\n' "\$@" >>"$work/$tool.log"
SH
  chmod +x "$work/bin/$tool"
  PATH="$work/bin:$PATH" sh "$remote/.lefthook/pre-commit/standards-${pair%:*}.sh" "${names[@]}" >/dev/null 2>&1
  assert_exit "standards-${pair%:*} succeeds" 0 "$?"
  assert_eq "standards-${pair%:*} checks exactly the shell files" \
    "$(LC_ALL=C sort <<<"$expected")" "$(LC_ALL=C sort "$work/$tool.log")"
  rm "$work/$tool.log"
  PATH="$work/bin:$PATH" sh "$remote/.lefthook/pre-commit/standards-${pair%:*}.sh" python-tool linked >/dev/null 2>&1
  assert_exit "standards-${pair%:*} passes when no shell file is staged" 0 "$?"
  assert_file_absent "standards-${pair%:*} does not start $tool when no shell file is staged" "$work/$tool.log"
done

check_real_shfmt() {
  local name
  printf '#!/usr/bin/env bash\nif true; then\n\techo "a"\nfi\n' | tee "$work/formatted" >correct.sh
  printf '#!/usr/bin/env bash\nif   true;then\n echo "a"\n  fi\n' | tee untidy >untidy.sh
  sh "$remote/.lefthook/pre-commit/standards-format-shell.sh" correct.sh untidy.sh untidy
  assert_exit 'standards-format-shell succeeds with the real shfmt' 0 "$?"
  for name in correct.sh untidy.sh untidy; do
    assert_silent "standards-format-shell leaves $name in the layout of shfmt" "$(cmp "$work/formatted" "$name" 2>&1)"
  done
}
if command -v shfmt >/dev/null 2>&1; then
  check_real_shfmt
else
  skip_case 'shfmt not installed'
fi

[[ $FAILED -eq 0 ]] || exit 1
