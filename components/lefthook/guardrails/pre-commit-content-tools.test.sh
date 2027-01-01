#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

SHIMS="$WORK/shims"
SHIMS_FB="$WORK/shims-fb"
mkdir "$SHIMS" "$SHIMS_FB"
SCAN_TOOLS=(awk sort cut)
HAS_GL=0
if command -v gitleaks >/dev/null 2>&1; then HAS_GL=1; else echo "SKIP: gitleaks not installed" >&2; fi
write_shim() {
  printf '#!%s\n[ "$SHIM_TOOL" != %s ] || { echo "%s: fatal error: internal error" >&2; exit 2; }\nexec %q "$@"\n' \
    "$BASH" "$2" "$2" "$(command -v "$2")" >"$1/$2"
  chmod +x "$1/$2"
}
for t in "${SCAN_TOOLS[@]}"; do write_shim "$SHIMS_FB" "$t"; done
((! HAS_GL)) || write_shim "$SHIMS" gitleaks
check_failing() {
  local err rc
  err="$(cd "$1" && PATH="$2" SHIM_TOOL="$3" "$BASH" "$CHECK" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s\n%s' "$rc" "${err##*$'\n'}" "$(grep -xF "guardrails: $3 exited 2 during the content scan" <<<"$err" | head -1)"
}
stopped_by() {
  printf '1|guardrails: the content scan did not finish, so this change was not fully scanned; fix the tool failure named above, then commit again.\nguardrails: %s exited 2 during the content scan' "$1"
}
new_repo
printf 'line one\nline two\ntoken=%s\nsee %s here\n' "$FAKE_GHP" "$FAKE_LINUX" >"$REPO/notes.md"
git -C "$REPO" add notes.md
((! HAS_GL)) || expect "a failing gitleaks blocks and is named" "$(stopped_by gitleaks)" "$(check_failing "$REPO" "$SHIMS:$PATH" gitleaks)"
for t in "${SCAN_TOOLS[@]}"; do
  expect "a failing $t blocks the fallback scan and is named" "$(stopped_by "$t")" "$(check_failing "$REPO" "$SHIMS_FB:$OLD_GIT:$PATH" "$t")"
done
got="$(TMPDIR="$WORK/missing" check "$REPO")"
expect "a temp folder that cannot be made blocks the commit and names the fix" "1|yes|yes" \
  "${got%%|*}|$(says "$got" "could not write to a temp directory under $WORK/missing, so this check did not run. Fix: ")|$(says "$got" 'then commit again. Not a fix: skipping the hook.')"
if ((HAS_GL)); then
  GIT_FAILS="$WORK/git-fails"
  mkdir "$GIT_FAILS"
  printf '#!%s\necho "ERR [git] fatal: planted" >&2\n' "$BASH" >"$GIT_FAILS/gitleaks"
  chmod +x "$GIT_FAILS/gitleaks"
  for mode in "" --worktree; do
    got="$(PATH="$GIT_FAILS:$OLD_GIT:$PATH" check "$REPO" $mode)"
    expect "a Gitleaks that exits 0 after a Git error blocks the scan of extracted content ${mode:-at a commit}" "1|yes|yes" \
      "${got%%|*}|$(says "$got" 'gitleaks exited 0 during the content scan')|$(says "$got" 'fatal: planted')"
  done

  STOPS="$WORK/stops"
  mkdir "$STOPS"
  printf '#!%s\n[ "$1" != init ] || { echo "fatal: planted" >&2; exit 128; }\nexec %q "$@"\n' \
    "$BASH" "$OLD_GIT/git" >"$STOPS/git"
  chmod +x "$STOPS/git"
  got="$(PATH="$STOPS:$PATH" check "$REPO")"
  expect "a Git that cannot prepare the text is named instead of Gitleaks" "1|yes|yes|no" \
    "${got%%|*}|$(says "$got" 'git could not prepare the text for the content scan')|$(says "$got" 'fatal: planted')|$(says "$got" 'gitleaks exited')"

  NO_SPACE="$WORK/no-space"
  mkdir "$NO_SPACE"
  printf '#!%s\ncase "$*" in *gl-empty*) exit 1 ;; esac\nexec %q "$@"\n' \
    "$BASH" "$(command -v mkdir)" >"$NO_SPACE/mkdir"
  chmod +x "$NO_SPACE/mkdir"
  got="$(PATH="$NO_SPACE:$PATH" check "$REPO")"
  expect "a full temp folder is reported without a scan of the message" "1|yes|no" \
    "${got%%|*}|$(says "$got" 'guardrails: this change: could not be scanned')|$(says "$got" 'text withheld')"
fi

if ((HAS_GL)); then
  new_repo
  printf 'token=%s\n' "$FAKE_GHP" >>"$REPO/notes.md"
  git -C "$REPO" add notes.md
  got="$(GIT_TRACE=1 check "$REPO")"
  expect "a message from Git during the gitleaks scan blocks, because gitleaks then misses a token" "1|yes" \
    "${got%%|*}|$(says "$got" 'gitleaks stops reading when Git writes a message, so a secret could pass.')"

  REINDENT_AWK="$WORK/reindent-awk"
  mkdir "$REINDENT_AWK"
  printf '#!%s\ncase "$*" in *non-reindent-ranges.awk*) exit 2 ;; esac\nexec %q "$@"\n' \
    "$BASH" "$(command -v awk)" >"$REINDENT_AWK/awk"
  chmod +x "$REINDENT_AWK/awk"
  new_repo
  printf 'line one\nline two\nsee %s here\n' "$FAKE_LINUX" >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  got="$(PATH="$REINDENT_AWK:$PATH" check "$REPO")"
  expect "a failing reindent line filter blocks the gitleaks scan and names the file" "1|yes" \
    "${got%%|*}|$(says "$got" 'awk exited 2 while checking reindented lines in notes.md')"
fi

new_repo
printf '*.sec diff=hide\n' >"$REPO/.gitattributes"
git -C "$REPO" config diff.hide.textconv true
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/payload.sec"
git -C "$REPO" add .gitattributes payload.sec
expect "a custom textconv diff driver cannot hide a staged token" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO")"
err="$(cd "$REPO" && PATH="$OLD_GIT:$PATH" "$BASH" "$CHECK" 2>&1 >/dev/null)"
rc=$?
expect "git < 2.40 falls back and still blocks a token under a custom textconv driver" \
  "1|payload.sec:2: secret or credential pattern: GitHub PAT" \
  "$rc|$(head -1 <<<"$err")"

if ((HAS_GL)); then
  COLORED="$WORK/colored"
  mkdir "$COLORED"
  git config --file "$COLORED/.gitconfig" color.ui always
  git config --file "$COLORED/.gitconfig" color.diff always
  printf '#!%s\n[ "${1:-}" != version ] || { echo "git version 2.31.0"; exit 0; }\nunset GIT_CONFIG_GLOBAL\nHOME=%q exec %q "$@"\n' \
    "$BASH" "$COLORED" "$(real_tool::path git)" >"$COLORED/git"
  chmod +x "$COLORED/git"
  new_repo
  printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  expect "git < 2.32, which reads the user's settings, finds a token when they color every diff" \
    "1|notes.md:2: secret or credential pattern: GitHub PAT
$HINT" "$(PATH="$COLORED:$PATH" check "$REPO")"
fi

expect "the scan uses no command that bash 3.2 lacks" "" \
  "$(grep -nE '^[[:space:]]*(mapfile|readarray)[[:space:]]' "$HERE"/{content-scan,gitleaks-scan,hook-git,hook-json,hook-path,hook-stdin,pre-commit-content,pre-push-content}.sh)"

new_repo
printf 'line one\ntoken=%s\n' "$FAKE_GHP" >"$REPO/notes.md"
git -C "$REPO" add notes.md
NEEDS_GL='guardrails: gitleaks is not on PATH, so the content scan did not run. Fix: install it, https://github.com/gitleaks/gitleaks#installing, then commit again. Not a fix: skipping the hook.'
expect "missing gitleaks stops a planted token and names the fix (human)" "1|$NEEDS_GL" "$(PATH="$NO_GL" check "$REPO")"
expect "missing gitleaks stops a planted token and names the fix (agent)" "1|$NEEDS_GL" "$(PATH="$NO_GL" CLAUDECODE=1 check "$REPO")"
expect "checks.skipmissing=gitleaks cannot skip the scan when gitleaks is absent" "1|$NEEDS_GL" \
  "$(PATH="$NO_GL" CLAUDECODE=1 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=checks.skipmissing GIT_CONFIG_VALUE_0=gitleaks check "$REPO")"
printf 'clean\n' >"$REPO/notes.md"
git -C "$REPO" add notes.md
expect "missing gitleaks stops a clean staged file and names the fix" "1|$NEEDS_GL" "$(PATH="$NO_GL" check "$REPO")"
expect "missing gitleaks stops --worktree with a change and names the fix" "1|$NEEDS_GL" "$(PATH="$NO_GL" check "$REPO" --worktree)"
git -C "$REPO" commit -q -m clean --no-verify
expect "missing gitleaks stops --worktree when nothing changed and names the fix" "1|$NEEDS_GL" "$(PATH="$NO_GL" check "$REPO" --worktree)"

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
mkdir -p "$COPY"/{git-hooks,hooks,lib/git-hooks/shared}
cp "$HERE"/{pre-commit-content,pre-push-content,push-destination,content-scan,gitleaks-scan}.sh "$HERE"/{commit-ranges,non-reindent-ranges}.awk "$HERE/gitleaks-content.toml" "$COPY/git-hooks"
cp "$HERE"/hook-{json,stdin,git,path}.sh "$COPY/hooks"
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
notes.md:2: machine-specific path (home folder of one person)
$HINT"
expect "the plugin folder layout: each file finds its siblings, and check-lib.sh can be a wrapper" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
expect "the plugin folder layout finds the same in the fallback" "$want" \
  "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check_with_fallback "$REPO")"
expect "the plugin folder layout: the pre-push scan loads through the wrapper" "0|wrapper of pre-push-content.sh" \
  "$(CHECK="$COPY/git-hooks/pre-push-content.sh" check "$REPO" </dev/null)"
git init -q "$COPY"
git -C "$COPY" add .
for part in git-hooks/{{commit,non-reindent}-ranges.awk,gitleaks-scan.sh,gitleaks-content.toml} hooks/hook-{json,stdin,git,path}.sh \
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

if command -v lefthook >/dev/null; then
  ROOT="$PLUGIN/../.."
  mkdir -p "$WORK/remote/components/lefthook"
  cp -R "$ROOT/.lefthook" "$WORK/remote"
  cp -R "$PLUGIN"/{lib,guardrails,guardrails.yaml} "$WORK/remote/components/lefthook"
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
else
  echo "SKIP: lefthook not installed" >&2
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
    "${got%%|*}|$(says "$got" 'automation-conventions.sh is missing or empty in ')|$(says "$got" "Fix: $RESTORE_FIX_WITH_PLUGIN. Not a fix: ")"
  cp "$PLUGIN/lib/automation-conventions.sh" "$COPY/lib"
  expect "restoring the $state automation-conventions.sh clears that" "0|wrapper of pre-commit-content.sh" \
    "$(CHECK="$COPY/git-hooks/pre-commit-content.sh" check "$REPO")"
done

echo "pre-commit-content-tools: $PASS passed, $FAIL failed"
((FAIL == 0))
