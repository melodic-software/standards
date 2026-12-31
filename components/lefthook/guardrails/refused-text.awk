function found(text, value,    from, at, before, after) {
  from = 1
  while ((at = index(substr(text, from), value)) > 0) {
    at += from - 1
    before = at > 1 ? substr(text, at - 1, 1) : ""
    after = substr(text, at + length(value), 1)
    if (value !~ /@/ || (before !~ /[a-z0-9._%+-]/ && after !~ /[a-z0-9-]/)) return 1
    from = at + 1
  }
  return 0
}
function holds(text, value) {
  text = tolower(text)
  if (found(text, value)) return 1
  # Why: in "\nname@host" and "%3Cname%40host" an escape hides the start of the address or its "@".
  gsub(/%40/, "@", text)
  gsub(/\\(u[0-9a-f][0-9a-f][0-9a-f][0-9a-f]|[nrt])|%[0-9a-f][0-9a-f]/, " ", text)
  return found(text, value)
}
function refused(text,    i) {
  for (i = 1; i <= count; i++) if (holds(text, values[i])) return 1
  return 0
}
function check(text, place) {
  if (!(place in reported) && refused(text)) { print place; reported[place] }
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
in_message { check($0, "commit message"); next }
# Invariant: refused-text.sh ends the variables with this line, so no line of the message can end them.
$0 == "\001" && variables { in_message = 1; next }
variables {
  if (sub(/^GIT_AUTHOR_IDENT=/, "")) check($0, "author of the commit")
  else if (sub(/^GIT_COMMITTER_IDENT=/, "")) check($0, "committer of the commit")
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
