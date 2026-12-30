#!/bin/sh
set -eu

event="$1"
case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
list_command="$(git config --get guardrails.refusedTextCommand)" || exit 0
[ -n "$list_command" ] || exit 0

if ! REFUSED_TEXT="$(sh -c "$list_command")"; then
  {
    echo 'guardrails: the command in guardrails.refusedTextCommand failed, so the refused text check did not run.'
    printf 'Fix: run it by hand and correct the cause: %s\n' "$list_command"
    echo 'Not a fix: removing the setting or skipping the hook.'
  } >&2
  exit 1
fi
[ -n "$REFUSED_TEXT" ] || exit 0
# Why: a repository or an agent can set another user.email, so the one of the computer decides.
OWN_ADDRESS="" cleanup=""
while read -r scope setting value; do
  case "$scope $setting" in
    "global user.email") OWN_ADDRESS="$value" ;;
    *" user.email") other_address="$value" ;;
    *" commit.cleanup") cleanup="$value" ;;
    *) ;;
  esac
done <<EOF
$(git config --show-scope --get-regexp '^(user\.email|commit\.cleanup)$' || true)
EOF
OWN_ADDRESS="${OWN_ADDRESS:-${other_address:-}}"
export REFUSED_TEXT OWN_ADDRESS

find_refused() {
  awk -v variables="${1:-}" -f "$here/refused-text.awk"
}

kept_message() {
  message="$(sed '/^. -* >8 -*$/,$d' "$1")"
  case "${GIT_EDITOR:-} $cleanup" in
    ": "* | *" verbatim" | *" whitespace" | *" scissors") printf '%s\n' "$message" ;;
    # Why: Git removes its own comment lines after this hook, and they can name a file that the commit deletes.
    *) printf '%s\n' "$message" | git stripspace --strip-comments ;;
  esac
}

staged_findings() {
  if ! git diff --cached --no-ext-diff --no-textconv --no-color --no-renames --text --unified=0 --inter-hunk-context=0 \
    --src-prefix=a/ --dst-prefix=b/ --diff-filter=d "$@" >"$staged_diff"; then
    echo 'guardrails: git diff failed, so the refused text check did not run. Fix: correct the cause that Git names above. Not a fix: skipping the hook.' >&2
    return 1
  fi
  find_refused <"$staged_diff"
}

case "$event" in
  commit-msg)
    found="$(
      {
        git var -l || true
        printf '\001\n'
        kept_message "$2"
      } | find_refused variables
    )"
    ;;
  *)
    staged_diff="$(mktemp)"
    trap 'rm -f "$staged_diff"' EXIT
    found="$(staged_findings)"
    merge_heads="$(git rev-parse --git-path MERGE_HEAD)"
    if [ -n "$found" ] && [ -f "$merge_heads" ]; then
      while read -r head; do
        # Why: a line that the merged branch already holds is not added by this commit.
        in_merge="$(staged_findings "$head")"
        found="$(printf '%s\n' "$found" | grep -Fx -- "$in_merge" || true)"
        [ -n "$found" ] || break
      done <"$merge_heads"
    fi
    ;;
esac
[ -n "$found" ] || exit 0

{
  echo 'guardrails: this commit holds text that must not leave this computer, such as the address of an account signed in to an agent tool:'
  printf '%s\n' "$found" | sed 's/^/  /'
  echo 'Fix: remove it. For the identity of the owner, use the name and email from the Git configuration.'
  echo 'Not a fix: skipping the hook, or removing guardrails.refusedTextCommand from the Git configuration.'
} >&2
exit 1
