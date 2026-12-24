BEGIN { if (kept != "") printf "" > kept }
function bare(s) { s = substr(s, 2); sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
function close_range(set) {
  if (lo[set] && set == "kept") printf "%s\t%d\t%d\n", path, lo[set], hi[set] > kept
  else if (lo[set]) printf "%s\t%d\t%d\n", path, lo[set], hi[set]
  lo[set] = 0
}
function extend(set, n) {
  if (lo[set] && n == hi[set] + 1) { hi[set]++; return }
  close_range(set)
  lo[set] = hi[set] = n
}
function flush(i, moved) {
  for (i = 1; i <= na; i++) {
    moved = gone[key[i]] > 0
    if (moved) gone[key[i]]--
    if (!(moved && skip)) extend("listed", at[i])
    if (!moved && kept != "") extend("kept", at[i])
  }
  close_range("listed")
  close_range("kept")
  na = 0; split("", gone)
}
left > 0 || right > 0 {
  c = substr($0, 1, 1)
  if (c == " ") { left--; right--; line++; next }
  if (c == "-") { left--; if (skip || kept != "") gone[bare($0)]++; next }
  if (c == "+") { right--; if (path != "") { na++; at[na] = line; key[na] = bare($0) } line++; next }
  if (c == "\\") next
}
/^\+\+\+ / { flush(); path = substr($0, 5); sub(/\t$/, "", path); if (path ~ /^b\//) path = substr(path, 3); else path = ""; next }
/^@@ / {
  split($2, o, ",")
  left = (o[2] == "") ? 1 : o[2] + 0
  split($3, n, ",")
  line = substr(n[1], 2) + 0
  right = (n[2] == "") ? 1 : n[2] + 0
}
END { flush() }
