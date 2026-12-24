#!/bin/sh
set -u

case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
for part in push-destination.sh commit-identity.awk; do
  if [ ! -s "$here/$part" ]; then
    printf 'guardrails: %s is missing or empty in %s, so commit identity was not checked; push blocked. Fix: restore it from Git or run the sync that writes it; for an installed or fetched hook, repeat the install with --force (lefthook install --force for a folder in lefthook-remotes). Not a fix: skipping the hook or writing the file by hand.\n' "$part" "$here" >&2
    exit 1
  fi
done
# shellcheck source=push-destination.sh
. "$here/push-destination.sh" || exit 1

remote="${1:-origin}"
remote_url="${2:-}"

cr="$(printf '\r')"
nl='
'
revisions=""

while IFS=" $cr" read -r _ lsha _ rsha _ || [ -n "$lsha" ]; do
  [ -n "$lsha" ] || continue
  case "$lsha" in
    *[!0]*) ;;
    *) continue ;;
  esac
  git rev-parse --verify --quiet "${lsha}^{commit}" >/dev/null 2>&1 || continue
  revisions="$revisions${revisions:+$nl}$lsha"
  case "$rsha" in
    *[!0]*)
      if git cat-file -e "${rsha}^{commit}" 2>/dev/null; then
        revisions="$revisions$nl^$rsha"
      fi
      ;;
    *) ;;
  esac
done

[ -n "$revisions" ] || exit 0

require_sig=0
if [ "$(git config --bool --get commit.gpgsign 2>/dev/null || true)" = "true" ]; then
  require_sig=1
fi

find_push_destination "$remote" "$remote_url"
if [ -n "$destination_name" ] && [ -n "$(git for-each-ref --count=1 "refs/remotes/$destination_name/" 2>/dev/null)" ]; then
  set -- --not "--remotes=$destination_name"
else
  list_destination_commits
  set --
fi
commits="$(list_new_commits "$revisions" "$@")"
rev_rc=$?
if [ "$rev_rc" -ne 0 ]; then
  printf 'guardrails: git rev-list exited %s while checking commit identity; push blocked.\n' "$rev_rc" >&2
  exit 1
fi
[ -n "$commits" ] || exit 0

findings="$(printf '%s\n' "$commits" | git cat-file --batch 2>/dev/null | LC_ALL=C awk -v BINMODE=rw -v require_sig="$require_sig" -f "$here/commit-identity.awk")"
awk_rc=$?

if [ "$awk_rc" -ne 0 ]; then
  printf 'guardrails: commit inspection exited %s; push blocked.\n' "$awk_rc" >&2
  exit 1
fi

if [ -n "$findings" ]; then
  destination_notice
  printf '%s\n' "$findings" >&2
  printf 'guardrails: fix the author/committer identity or commit signature above (amend or rebase with a real user.name, user.email, and signature when commit.gpgsign is true), then push again. Do not rewrite a commit that another remote already published: bring the push destination up to date from that remote first (a GitHub fork: gh repo sync <owner>/<fork>). Not a fix: skipping the hook.\n' >&2
  exit 1
fi

exit 0
