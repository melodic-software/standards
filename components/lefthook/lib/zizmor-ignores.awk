{
  setting = $0
  sub(/(^|[ \t]+)#.*$/, "", setting)
}

setting ~ /^  [a-z-]+:$/ {
  rule = setting
}

pass == "overlay" && setting ~ /^ +- / {
  workflow = setting
  gsub(/^ +- +|["' \t\r]/, "", workflow)
  sub(/[:#].*$/, "", workflow)
  ignores[rule] = ignores[rule] "      - " workflow "\n"
}

pass == "base" {
  print
}

pass == "base" && setting == "    ignore:" && rule in ignores {
  printf "%s", ignores[rule]
  delete ignores[rule]
}

END {
  for (rule in ignores) printf "%s\n    ignore:\n%s", rule, ignores[rule]
}
