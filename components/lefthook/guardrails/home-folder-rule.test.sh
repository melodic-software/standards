#!/usr/bin/env bash
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$HERE/../lib/git-hooks-test-helpers.sh"
isolate_git

S=/ B=$'\\'
mkdir "$WORK/files"

files_with_finding() {
  (cd "$WORK/files" && gitleaks dir . -c "$HERE/gitleaks-content.toml" --enable-rule path-home-folder --no-banner \
    --log-level error --exit-code 0 -f template --report-template <(printf '%s' '{{range .}}{{.File}}{{"\n"}}{{end}}') -r - |
    sed 's,^\./,,' | sort -u | tr '\n' ' ')
}
write_one_file_per_line() {
  rm -f "$WORK/files"/*
  want=""
  local text n=10
  for text in "$@"; do
    printf 'first line\n%s\n' "$text" >"$WORK/files/$n.txt"
    want+="$n.txt "
    n=$((n + 1))
  done
}

planted=(
  "cd ${S}home${S}jdoe${S}src"
  "root = ${S}home${S}jdoe"
  "\"${S}Users${S}jdoe${S}src\""
  "PATH=/usr/bin:${S}home${S}jdoe${S}bin"
  "<p>${S}home${S}jdoe${S}src</p>"
  "[${S}home${S}jdoe${S}a,${S}usr]"
  "file:${S}${S}${S}home${S}jdoe${S}a.md"
  "C:${B}Users${B}jdoe${B}src"
  "C:${B}${B}Users${B}${B}jdoe"
  "C:${S}Users${S}jdoe${S}src"
  "c:${B}users${B}jdoe"
  "C:${B}Users${B}JDOE~1${B}AppData"
  "${S}mnt${S}c${S}Users${S}jdoe"
  "${S}c${S}Users${S}jdoe${S}src"
  "${B}${B}wsl.localhost${B}Ubuntu${B}home${B}jdoe"
  "${S}home${S}用户${S}src"
  "${S}home${S}runner-up${S}src"
  "C:${B}Users${B}Bob Smith${B}src"
  "C:${B}${B}Users${B}${B}Bob van der Berg${B}${B}src"
  "${S}mnt${S}c${S}Users${S}Bob O'Neil${S}src"
  "C:${B}Users${B}User~1${B}src"
  "C:${S}Users${S}User~1"
  "${S}home${S}bob@example.com${S}src"
  "${S}home${S}runner${S}a and ${S}home${S}jdoe${S}b"
)
write_one_file_per_line "${planted[@]}"
expect "each form of a personal home folder is found" "$want" "$(files_with_finding)"

allowed=(
  "cd ~${S}src && ls \$HOME${S}src"
  "\${ROOT}${S}home${S}jdoe"
  "${S}home${S}<user>${S}src"
  "C:${B}Users${B}%USERNAME%${B}src"
  "C:${B}Users${B}\$env:USERNAME"
  "${S}home${S}runner${S}work"
  "${S}Users${S}Shared${S}cache"
  "C:${B}Users${B}Public${B}a"
  "${S}mnt${S}c${S}Users${S}EvalUser${S}a"
  "${S}home${S}someone."
  "C:${B}Users${B}Bob${B}src"
  "in ${S}home${S}bob and then ${S}usr${S}bin"
  "in C:${B}Users${B}bob and then C:${B}Windows${B}Temp"
  "in ${S}mnt${S}c${S}Users${S}bob and then ${S}mnt${S}c${S}tmp"
  "in C:${B}Users${B}bob and then the sentence ends"
  "${S}home${S}definitely-not-a-host-user${S}.ssh${S}id_rsa"
  "${S}home${S}..${S}mnt${S}c${S}work"
  "${S}mnt${S}c${S}work"
  "https:${S}${S}example.com${S}home${S}jdoe"
  "docs${S}home${S}jdoe.md"
  "${S}users${S}jdoe is a route"
)
write_one_file_per_line "${allowed[@]}"
expect "a variable, a placeholder and an account of no person pass" "" "$(files_with_finding)"

write_one_file_per_line
for name in page.mjs page.go page.css page.html page.svg page.ini page.ps1 Makefile; do
  printf 'x %shome%sjdoe%sa\n' "$S" "$S" "$S" >"$WORK/files/$name"
  want+="$name "
done
want="$(tr ' ' '\n' <<<"$want" | sort | tr '\n' ' ')"
expect "every text file type is read" "${want# }" "$(files_with_finding)"

echo "home-folder-rule: $PASS passed, $FAIL failed"
((FAIL == 0))
