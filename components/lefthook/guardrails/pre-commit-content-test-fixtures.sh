# shellcheck shell=bash
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT
unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT "${!GIT_CONFIG_KEY_@}" "${!GIT_CONFIG_VALUE_@}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/pre-commit-content.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"

WORK="$(mktemp -d)" || exit 2
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL="$WORK/no-global" GIT_CONFIG_NOSYSTEM=1

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"
# shellcheck source=../lib/real-tool.sh
source "$PLUGIN/lib/real-tool.sh"

SL='/'
FAKE_GHP="ghp_$(printf 'A%.0s' {1..36})"
FAKE_OPENAI="sk-$(printf 'A%.0s' {1..20})"
FAKE_LINUX="${SL}home${SL}alice${SL}projects${SL}demo${SL}src${SL}main.sh"
FAKE_MAC_SHARED="${SL}Users${SL}Shared${SL}cache"
FAKE_MAC="${SL}Users${SL}alice${SL}projects${SL}demo"

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name t
  git -C "$REPO" config user.email t@example.invalid
  printf 'line one\nline two\n' >"$REPO/notes.md"
  git -C "$REPO" add notes.md
  git -C "$REPO" commit -q -m seed --no-verify
}

check() {
  local repo="$1" err rc
  shift
  err="$(cd "$repo" && bash "$CHECK" "$@" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

check_without_gitleaks() {
  local repo="$1" err rc
  shift
  err="$(cd "$repo" && PATH="$NO_GL" "$BASH" "$CHECK" "$@" 2>&1 >/dev/null)"
  rc=$?
  printf '%s|%s' "$rc" "$err"
}

rc_of() {
  local got
  got="$(check "$@")"
  printf '%s' "${got%%|*}"
}

HINT='guardrails: remove the secrets or machine-specific paths above from the change (use a placeholder, an environment variable or a portable path), then commit again. Not a fix: an allow marker, moving a secret to an exempt folder, or skipping the hook.'
OVER='is over 1048576 bytes in its added lines, so the content scan did not read it; check it for secrets and machine-specific paths yourself.'
export FAKE_GHP FAKE_OPENAI FAKE_LINUX FAKE_MAC FAKE_MAC_SHARED HINT OVER

big_lines() { head -c 1200000 /dev/zero | tr '\0' 'a' | fold -w 99; }

NO_GL="$WORK/no-gitleaks"
mkdir "$NO_GL"
for b in git awk grep sed sort cut tr cat cmp wc head uniq mktemp rm mkdir cp mv dirname basename sh; do
  p="$(real_tool::path "$b" 2>/dev/null || true)"
  if [[ -n "$p" ]]; then
    printf '#!%s\nexec %q "$@"\n' "$BASH" "$p" >"$NO_GL/$b"
    chmod +x "$NO_GL/$b"
  fi
done
