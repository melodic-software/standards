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
