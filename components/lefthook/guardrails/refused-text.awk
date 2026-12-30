function holds(text, value,    from, at, before, after) {
  text = tolower(text)
  # Why: in "\nname@host" and "%3Cname@host" the character before the address belongs to an escape.
  gsub(/\\(u[0-9a-f][0-9a-f][0-9a-f][0-9a-f]|[nrt])|%[0-9a-f][0-9a-f]/, " ", text)
  from = 1
  while ((at = index(substr(text, from), value)) > 0) {
    at += from - 1
    before = at > 1 ? substr(text, at - 1, 1) : ""
    after = substr(text, at + length(value), 1)
    if (before !~ /[a-z0-9._%+-]/ && after !~ /[a-z0-9-]/) return 1
    from = at + 1
  }
  return 0
}
function refused(text,    i) {
  for (i = 1; i <= count; i++) if (holds(text, values[i])) return 1
  return 0
}
function check(text, place) {
  if (refused(text)) print place
}
BEGIN {
  total = split(ENVIRON["REFUSED_TEXT"], given, "\n")
  for (i = 1; i <= total; i++) {
    value = tolower(given[i])
    gsub(/^[ \t\r]+|[ \t\r]+$/, "", value)
    if (value != "" && value != tolower(ENVIRON["OWN_ADDRESS"])) values[++count] = value
  }
  if (!count) exit
}
event == "commit-msg" {
  if ($0 ~ /^. -+ >8 -+\r?$/) exit
  check($0, "commit message, line " NR)
  next
}
removed > 0 && /^-/ { removed--; next }
added > 0 && /^\+/ { check(substr($0, 2), path ", line " line); line++; added--; next }
/^diff --git / {
  # Invariant: without renames both names are equal, so the second one is the second half. Only this line names an empty file.
  names = substr($0, 12)
  path = substr(names, (length(names) + 1) / 2 + 1)
  gsub(/^"?b\/|"$/, "", path)
  if (refused(path)) {
    path = "a file whose name holds it (see git status)"
    print path
  }
  next
}
/^@@ / {
  split($2, old, ","); split($3, new, ",")
  removed = old[2] == "" ? 1 : old[2]
  added = new[2] == "" ? 1 : new[2]
  line = substr(new[1], 2) + 0
}
