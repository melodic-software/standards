#!/bin/sh
set -u

case "$0" in
  */*) here="${0%/*}" ;;
  *) here=. ;;
esac
if [ ! -f "$here/push-destination.sh" ]; then
  printf 'guardrails: push-destination.sh is missing in %s, so commit identity was not checked; push blocked. Fix: copy it there from components/lefthook/guardrails of melodic-software/standards. Not a fix: skipping the hook.\n' "$here" >&2
  exit 1
fi
# shellcheck source=push-destination.sh
. "$here/push-destination.sh" || exit 1

remote="${1:-origin}"
remote_url="${2:-}"

cr="$(printf '\r')"
nl='
'
revisions=""
seen_refs=0

while IFS= read -r line || [ -n "$line" ]; do
  line="${line%"$cr"}"
  [ -n "$line" ] || continue
  # shellcheck disable=SC2086 # pre-push stdin fields are space-separated SHAs and refs
  set -- $line
  lsha="${2:-}"
  rsha="${4:-}"
  [ -n "$lsha" ] || continue
  seen_refs=1
  case "$lsha" in
    *[!0]*) ;;
    *) continue ;;
  esac
  if git rev-parse --verify --quiet "${lsha}^{commit}" >/dev/null 2>&1; then
    revisions="$revisions${revisions:+$nl}$lsha"
  else
    continue
  fi
  case "$rsha" in
    *[!0]*)
      if git cat-file -e "${rsha}^{commit}" 2>/dev/null; then
        revisions="$revisions$nl^$rsha"
      fi
      ;;
    *) ;;
  esac
done

[ "$seen_refs" -eq 1 ] || exit 0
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

findings="$(printf '%s\n' "$commits" | git cat-file --batch 2>/dev/null | LC_ALL=C awk -v BINMODE=rw -v require_sig="$require_sig" '
  function trim(s) {
    sub(/^[ \t]+/, "", s)
    sub(/[ \t]+$/, "", s)
    return s
  }
  function check_ident(short_oid, role, raw_name, raw_email,    n, e, at, local_part, domain, tld, parts, nparts) {
    n = tolower(trim(raw_name))
    e = tolower(trim(raw_email))
    if (n == "") {
      printf "%s: %s name is empty\n", short_oid, role
    } else if (length(n) == 1 || n == "your name" || n == "test" || n == "test user" || n == "testuser" || n == "placeholder" || n == "example" || n == "example user" || n == "unknown" || n == "anonymous" || n == "nobody") {
      printf "%s: %s name \"%s\" looks like a placeholder\n", short_oid, role, trim(raw_name)
    }
    if (e == "" || e ~ /[ \t]/ || e !~ /^[^@]+@[^@]+\.[^@]+$/) {
      printf "%s: %s email \"%s\" is invalid\n", short_oid, role, trim(raw_email)
      return
    }
    at = index(e, "@")
    local_part = substr(e, 1, at - 1)
    domain = substr(e, at + 1)
    if (domain ~ /^\./ || domain ~ /\.$/ || domain ~ /\.\./) {
      printf "%s: %s email \"%s\" is invalid\n", short_oid, role, trim(raw_email)
      return
    }
    nparts = split(domain, parts, ".")
    tld = parts[nparts]
    if (length(tld) < 2 || domain ~ /(^|\.)example\.(com|org|net)$/ || tld == "example" || tld == "invalid" || tld == "test" || tld == "localhost" || tld == "local" || tld == "localdomain" || local_part == "placeholder" || (local_part == "test" && domain ~ /^test\./)) {
      printf "%s: %s email \"%s\" looks like a placeholder\n", short_oid, role, trim(raw_email)
    }
  }
  function parse_ident(line, prefix_len,    rest, lt, gt) {
    rest = substr(line, prefix_len + 1)
    sub(/ [0-9]+ [+-][0-9]+$/, "", rest)
    lt = index(rest, "<")
    gt = index(rest, ">")
    if (lt > 0 && gt > lt) {
      parsed_name = substr(rest, 1, lt - 1)
      parsed_email = substr(rest, lt + 1, gt - lt - 1)
    } else {
      parsed_name = ""
      parsed_email = ""
    }
  }
  function finish(    short_oid) {
    if (oid == "") return
    count++
    short_oid = substr(oid, 1, 12)
    check_ident(short_oid, "author", author_name, author_email)
    check_ident(short_oid, "committer", committer_name, committer_email)
    if (require_sig == 1 && !has_sig) {
      printf "%s: unsigned commit (commit.gpgsign is true)\n", short_oid
    }
  }
  {
    len = length($0)
    if (pos == next_head) {
      finish()
      split($0, f, " ")
      if (f[2] == "commit") {
        oid = f[1]
        in_hdr = 1
        has_sig = 0
        author_name = ""; author_email = ""
        committer_name = ""; committer_email = ""
        next_head = pos + len + 1 + (f[3] + 0) + 1
      } else {
        oid = ""
        in_hdr = 0
        if (f[2] == "missing") next_head = pos + len + 1
        else next_head = pos + len + 1 + (f[3] + 0) + 1
      }
    } else if (in_hdr) {
      if ($0 == "") {
        in_hdr = 0
      } else if ($0 ~ /^gpgsig(-sha256)? /) {
        has_sig = 1
      } else if ($0 ~ /^author /) {
        parse_ident($0, 7)
        author_name = parsed_name
        author_email = parsed_email
      } else if ($0 ~ /^committer /) {
        parse_ident($0, 10)
        committer_name = parsed_name
        committer_email = parsed_email
      }
    }
    pos += len + 1
  }
  END {
    finish()
    if (pos != next_head || count == 0) exit 2
  }
')"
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
