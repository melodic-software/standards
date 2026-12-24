#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

SHIMS="$WORK/shims"
SHIMS_FB="$WORK/shims-fb"
mkdir "$SHIMS" "$SHIMS_FB"
HAS_GL=0
command -v gitleaks >/dev/null 2>&1 && HAS_GL=1
for t in gitleaks awk grep sed sort cut; do
  if [[ "$t" == gitleaks && "$HAS_GL" -eq 0 ]]; then
    continue
  fi
  printf '#!%s\ncase " $* " in\n*"$SHIM_FAIL"*) echo "%s: cmd. line:2: fatal error: internal error" >&2; [ -z "$SHIM_RC" ] || cat >/dev/null; exit "${SHIM_RC:-2}" ;;\nesac\nexec %q "$@"\n' \
    "$BASH" "$t" "$(command -v "$t")" >"$SHIMS/$t"
  chmod +x "$SHIMS/$t"
  if [[ "$t" != gitleaks ]]; then
    cp "$SHIMS/$t" "$SHIMS_FB/$t"
  fi
done
check_failing() {
  local err rc
  err="$(cd "$1" && PATH="$SHIMS:$PATH" SHIM_FAIL="$2" "$BASH" "$CHECK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "${err##*$'\n'}"
}
check_failing_fb() {
  local err rc
  err="$(cd "$1" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL="$2" "$BASH" "$CHECK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "${err##*$'\n'}"
}
SCAN_ERR='guardrails: the content scan did not finish, so this change was not fully scanned; fix the tool failure named above, then commit again.'
if ((HAS_GL)); then
  for c in \
    'the gitleaks scan|--staged|token='"$FAKE_GHP"'\n' \
    'the reindent line filter|non-reindent-ranges.awk|see '"$FAKE_LINUX"' here\n' \
    'the findings sort|-k1,1|token='"$FAKE_GHP"'\n'; do
    IFS='|' read -r label marker body <<<"$c"
    new_repo
    printf 'line one\nline two\n%b' "$body" >"$REPO/notes.md"
    git -C "$REPO" add notes.md
    expect "a failing scan tool blocks: $label" "1|$SCAN_ERR" "$(check_failing "$REPO" "$marker")"
  done
fi
for c in \
  'the changed-line ranges|changed-ranges.awk|token='"$FAKE_GHP"'\n' \
  'the added-lines filter|left == 1|token='"$FAKE_GHP"'\n' \
  'the findings filter|match($0, /:[0-9]+: /)|token='"$FAKE_GHP"'\n' \
  'the path findings|found[id]|see '"$FAKE_LINUX"' here\n' \
  'the per-file path findings|tag=|accent \303\251\n' \
  'the macOS Shared re-test|keep=|a '"$FAKE_MAC_SHARED"' b '"$FAKE_MAC"'\n' \
  'the secret prefilter grep|-hE|token='"$FAKE_GHP"'\n' \
  'the secret findings sed|(line|token='"$FAKE_GHP"'\n' \
  'the fallback findings sort|-k1,1n|token='"$FAKE_GHP"'\n' \
  'the findings cut|-f3-|token='"$FAKE_GHP"'\n'; do
  IFS='|' read -r label marker body <<<"$c"
  new_repo
  printf 'line one\nline two\n%b' "$body" >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  expect "a failing fallback scan tool blocks: $label" "1|$SCAN_ERR" "$(check_failing_fb "$REPO" "$marker")"
done
new_repo
printf 'line one\nline two\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
if ((HAS_GL)); then
  err="$(cd "$REPO" && PATH="$SHIMS:$PATH" SHIM_FAIL='--staged' "$BASH" "$CHECK" 2>&1 >/dev/null)"
  expect "a failing scan tool is named even when its stderr is discarded" yes \
    "$(grep -qxF 'guardrails: gitleaks exited 2 during the content scan' <<<"$err" && echo yes)"
fi
err="$(cd "$REPO" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL='-hE' "$BASH" "$CHECK" 2>&1 >/dev/null)"
expect "a failing fallback grep is named even when its stderr is discarded" yes \
  "$(grep -qxF 'guardrails: grep exited 2 during the content scan' <<<"$err" && echo yes)"

new_repo
printf '*.sec diff=hide\n' >"$REPO/.gitattributes"
git -C "$REPO" config diff.hide.textconv true
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/payload.sec"
git -C "$REPO" add .gitattributes payload.sec
expect "a custom textconv diff driver cannot hide a staged token" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
OLD_GIT="$WORK/old-git"
mkdir -p "$OLD_GIT"
printf '#!%s\nif [ "${1:-}" = version ]; then echo "git version 2.39.0"; exit 0; fi\nexec %q "$@"\n' \
  "$BASH" "$(command -v git)" >"$OLD_GIT/git"
chmod +x "$OLD_GIT/git"
err="$(cd "$REPO" && PATH="$OLD_GIT:$PATH" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "git < 2.40 falls back and still blocks a token under a custom textconv driver" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"

new_repo
printf 'MZ\0token=%s\n' "$FAKE_GHP" >"$REPO/n.bin"
git -C "$REPO" add n.bin
expect "a failing scan tool blocks: the NUL-file pass merge" "1|$SCAN_ERR" "$(check_failing "$REPO" 'p2 = 1')"
for c in 'notes.md|token='"$FAKE_GHP"'\n' 'n.bin|MZ\0token='"$FAKE_GHP"'\n'; do
  IFS='|' read -r f body <<<"$c"
  new_repo
  printf '%b' "$body" >"$REPO/$f"
  git -C "$REPO" add "$f"
  expect "a secret whose label step prints nothing still blocks: $f" "1|$HINT" "$(SHIM_RC=0 check_failing_fb "$REPO" '-d: -f1')"
  err="$(cd "$REPO" && PATH="$SHIMS_FB:$NO_GL" SHIM_FAIL='-d: -f1' SHIM_RC=0 "$BASH" "$CHECK" 2>&1 >/dev/null)"
  expect "a secret whose label step prints nothing names its file: $f" yes \
    "$(grep -qxF "$f: secret or credential pattern: a secret pattern (line unknown)" <<<"$err" && echo yes)"
done
new_repo
printf 'line one\nline two\nclean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a scan whose tools all succeed passes through the shims" "0|" "$(check_failing "$REPO" 'no-such-marker')"

new_repo
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks falls back and blocks a planted token (human)" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
err="$(cd "$REPO" && PATH="$NO_GL" CLAUDECODE=1 "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks falls back and blocks a planted token (agent)" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
err="$(cd "$REPO" && PATH="$NO_GL" CLAUDECODE=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing GIT_CONFIG_VALUE_0=gitleaks "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "checks.skipmissing=gitleaks cannot bypass detection when gitleaks is absent" \
  "1|notes.md:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"
printf 'clean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks passes a clean staged file via fallback" "0|" "$rc|$err"
err="$(cd "$REPO" && PATH="$NO_GL" "$BASH" "$CHECK" --worktree 2>&1 >/dev/null)"
rc=$?
expect "missing gitleaks passes --worktree cleanly" "0|" "$rc|$err"

FAKE_GL="$WORK/fake-gitleaks"
mkdir "$FAKE_GL"
cat >"$FAKE_GL/gitleaks" <<'EOF'
#!/usr/bin/env bash
while [[ "$1" != -r ]]; do shift; done
printf '%s\x1f%s\x1fa rule\x1f1\x1fghost.md\0' "$FAKE_GL_COMMIT" secret-github-pat "$FAKE_GL_COMMIT" other-rule >"$2"
exit 99
EOF
chmod +x "$FAKE_GL/gitleaks"
UNATTRIBUTABLE="guardrails: unattributable gitleaks finding for ghost.md (secret-github-pat)
guardrails: the content scan did not finish, so this change was not fully scanned; fix the tool failure named above, then"
new_repo
printf 'clean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "a Gitleaks secret finding for a file that is not staged blocks, and other rule ids are ignored" \
  "1|$UNATTRIBUTABLE commit again." "$(FAKE_GL_COMMIT="" PATH="$FAKE_GL:$PATH" check "$REPO")"
expect "a Gitleaks secret finding for a commit that is not pushed blocks, and other rule ids are ignored" \
  "1|$UNATTRIBUTABLE push again." \
  "$(printf 'refs/heads/main %s refs/heads/main %040d\n' "$(git -C "$REPO" rev-parse HEAD)" 0 |
    FAKE_GL_COMMIT=unknown PATH="$FAKE_GL:$PATH" CHECK="$HERE/pre-push-content.sh" check "$REPO" origin "$WORK/none.git")"

COPY="$WORK/plugin"
mkdir -p "$COPY"/{git-hooks,hooks,lib/git-hooks/shared,lib/secret-detection,lib/path-detection}
cp "$HERE"/{pre-commit-content,pre-push-content,push-destination,content-scan,gitleaks-scan}.sh "$HERE"/{commit-ranges,non-reindent-ranges}.awk "$HERE/gitleaks-content.toml" "$COPY/git-hooks"
cp "$HERE"/hook-{json,stdin,git,path}.sh "$COPY/hooks"
cp "$HERE/secret-patterns.sh" "$COPY/lib/secret-detection"
cp "$HERE/hardcoded-path-patterns.sh" "$PLUGIN/../path-detection/machine-path-patterns.sh" "$COPY/lib/path-detection"
cp "$PLUGIN"/lib/{{check-lib,missing-tool}.sh,{changed-ranges,nul-blob-paths}.awk} "$COPY/lib/git-hooks/shared"
cat >"$COPY/lib/git-hooks/check-lib.sh" <<'EOF'
lib="${lib%/*}/shared/check-lib.sh"
. "$lib" || exit 1
printf 'wrapper of %s\n' "${0##*/}" >&2
EOF
new_repo
printf 'token=%s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
want="1|wrapper of pre-commit-content.sh
notes.md:1: secret or credential pattern: GitHub PAT
notes.md:2: machine-specific path (Linux user path detected)
$HINT"
expect "the plugin folder layout: each file finds its siblings, and check-lib.sh can be a wrapper" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
expect "the plugin folder layout without gitleaks finds the same" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check_without_gitleaks "$REPO")"
expect "the plugin folder layout: the pre-push scan loads through the wrapper" "0|wrapper of pre-push-content.sh" \
  "$(CHECK="$COPY/git-hooks/pre-push-content.sh" check "$REPO" </dev/null)"
git init -q "$COPY"
git -C "$COPY" add .
for part in git-hooks/{{commit,non-reindent}-ranges.awk,gitleaks-scan.sh} hooks/hook-{json,stdin,git,path}.sh \
  lib/secret-detection/secret-patterns.sh lib/path-detection/hardcoded-path-patterns.sh \
  lib/git-hooks/shared/{missing-tool.sh,{changed-ranges,nul-blob-paths}.awk}; do
  for state in missing empty; do
    spoil_part "$state" "$COPY/$part"
    got="$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
    folder="$COPY/${part%/*}"
    [[ "$part" != lib/git-hooks/* ]] || folder="$COPY/git-hooks/../${part%/*}"
    expect "with ${part##*/} $state the hook stops and names the fix" "1|yes" \
      "${got%%|*}|$(states_restore_fix "$got" "${part##*/}" "$folder")"
    git -C "$COPY" restore "$part"
    expect "restoring the $state ${part##*/} from Git clears that" "$want" \
      "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
  done
done
for state in missing empty; do
  spoil_part "$state" "$COPY/lib/path-detection/machine-path-patterns.sh"
  got="$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
  expect "with machine-path-patterns.sh $state the hook stops and names the fix, also for a plugin" "1|yes" \
    "${got%%|*}|$(says "$got" "machine-path-patterns.sh is missing or empty in $COPY/lib/path-detection, so this check did not run. Fix: restore it from Git or run the sync that writes it; for an installed or fetched hook, repeat the install with --force (lefthook install --force for a folder in lefthook-remotes); for an installed plugin, uninstall that plugin and install it again. Not a fix: skipping the hook or writing the file by hand.")"
  git -C "$COPY" restore lib/path-detection/machine-path-patterns.sh
  expect "restoring the $state machine-path-patterns.sh from Git clears that" "$want" \
    "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
done

if command -v lefthook >/dev/null; then
  ROOT="$PLUGIN/../.."
  mkdir -p "$WORK/remote/components/lefthook"
  cp -R "$ROOT/.lefthook" "$WORK/remote"
  cp -R "$PLUGIN"/{lib,guardrails,guardrails.yaml} "$WORK/remote/components/lefthook"
  cp -R "$PLUGIN/../path-detection" "$WORK/remote/components"
  git init -q -b main "$WORK/remote"
  git -C "$WORK/remote" add .
  git -C "$WORK/remote" -c user.name=t -c user.email=t@example.invalid commit -q -m seed --no-verify
  printf 'remotes:\n  - git_url: %s\n    configs:\n      - components/lefthook/guardrails.yaml\n' "$WORK/remote" >"$REPO/lefthook.yml"
  (cd "$REPO" && lefthook install) >/dev/null 2>&1
  fetched="$(cd "$REPO"/.git/info/lefthook-remotes/* && pwd)/components/lefthook/lib"
  remote_check() { (cd "$REPO" && lefthook run pre-commit --job standards-pre-commit-content 2>&1); }
  for state in missing empty; do
    spoil_part "$state" "$fetched/changed-ranges.awk"
    expect "a fetched hook with changed-ranges.awk $state stops" "yes" \
      "$(says "$(remote_check)" 'changed-ranges.awk is missing or empty in ')"
    (cd "$REPO" && lefthook install --force) >/dev/null 2>&1
    expect "lefthook install --force restores the $state file" "yes" \
      "$(says "$(remote_check)" 'notes.md:1: secret or credential pattern: GitHub PAT')"
  done
fi

new_repo
printf '{"conventions":{"sourceControl":{"contentScanExempt":["fixtures/"]}}}\n' >"$REPO/automation.json"
git -C "$REPO" add automation.json
git -C "$REPO" commit -q -m settings --no-verify
git -C "$REPO" update-ref refs/remotes/origin/main HEAD
git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
mkdir "$REPO/fixtures"
printf 'see %s here\n' "$FAKE_LINUX" >"$REPO/fixtures/a.md"
git -C "$REPO" add fixtures
cp "$PLUGIN"/lib/automation-conventions{.sh,-query.jq,-query.mjs} "$COPY/lib"
for state in missing empty; do
  spoil_part "$state" "$COPY/lib/automation-conventions.sh"
  got="$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
  expect "with automation-conventions.sh $state no path is exempt and the notice names the fix" "1|yes|yes" \
    "${got%%|*}|$(says "$got" 'automation-conventions.sh is missing or empty in ')|$(says "$got" 'Fix: restore it from Git')"
  cp "$PLUGIN/lib/automation-conventions.sh" "$COPY/lib"
  expect "restoring the $state automation-conventions.sh clears that" "0|wrapper of pre-commit-content.sh" \
    "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
done

echo "pre-commit-content-tools: $PASS passed, $FAIL failed"
((FAIL == 0))
