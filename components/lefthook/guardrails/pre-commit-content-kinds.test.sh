#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=pre-commit-content-test-fixtures.sh
source "$(dirname "${BASH_SOURCE[0]}")/pre-commit-content-test-fixtures.sh"

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "SKIP: gitleaks not installed"
  exit 0
fi

run_of() { printf "$1%.0s" $(seq "$2"); }
A20="$(run_of A 20)"
A36="$(run_of A 36)"
DIGITS=123456789012
KINDS=(
  "AWS Access Key|AKIA$(run_of A 16)"
  "AWS Access Key|ASIA$(run_of A 16)"
  "AWS Access Key|ABIA$(run_of A 16)"
  "AWS Access Key|ACCA$(run_of A 16)"
  "GitHub PAT|ghp_$A36"
  "GitHub OAuth Token|gho_$A36"
  "GitHub App Token|ghu_$A36"
  "GitHub App Token|ghs_$A36"
  "GitHub App Token|ghs_$(run_of A. 18)"
  "GitHub App Token|ghs_${DIGITS}_eyJ$A20"
  "GitHub App Token|ghs_eyJ$A20"
  "GitHub Fine-grained PAT|github_pat_$(run_of A 82)"
  "GitLab PAT|glpat-$A20"
  "Slack Bot Token|xoxb-$DIGITS-$DIGITS"
  "Slack User/App Token|xoxp-$DIGITS-"
  "Slack User/App Token|xoxe-$DIGITS-"
  "Stripe Key|sk_test_$A20"
  "Stripe Key|sk_live_$A20"
  "Stripe Key|sk_prod_$A20"
  "Stripe Key|rk_test_$A20"
  "Stripe Key|rk_live_$A20"
  "Stripe Key|rk_prod_$A20"
  "OpenAI API Key|sk-proj-$A20"
  "OpenAI API Key|sk-svcacct-$A20"
  "OpenAI API Key|sk-admin-$A20"
  "OpenAI API Key|sk-$A20"
  "Private Key (PEM)|-----BEGIN ""PRIVATE KEY-----"
  "Private Key (PEM)|-----BEGIN RSA ""PRIVATE KEY-----"
  "Anthropic OAuth Token|sk-ant-oat01-$(run_of A 80)"
  "Anthropic OAuth Token|sk-ant-ort01-$(run_of A 80)"
)

write_files() {
  local head="$1" name="$2" planted="$3" i text
  for i in "${!KINDS[@]}"; do
    text="harmless"
    [[ "$planted" == no ]] || text="${KINDS[i]#*|}"
    printf '%b%s\n' "$head" "$text" >"$REPO/$name$i.txt" || return 1
  done
}

want_findings() {
  local i
  for i in "${!KINDS[@]}"; do
    printf '%s.txt:%s: secret or credential pattern: %s\n' "$i" "$1" "${KINDS[i]%%|*}"
  done | sort
}

start_merge() {
  git -C "$REPO" switch -q -c side
  printf 'side\n' >"$REPO/side.md"
  git -C "$REPO" add side.md
  git -C "$REPO" commit -q -m side --no-verify
  git -C "$REPO" switch -q main
  git -C "$REPO" merge -q --no-commit --no-ff side >/dev/null 2>&1
}

judge() {
  local path="$1" head="$2" line="$3" name="$4" mode="${5:-}" planted got
  for planted in yes no; do
    new_repo
    [[ "$mode" != merge ]] || start_merge
    if ! write_files "$head" "$name" "$planted" 2>/dev/null; then
      echo "SKIP: this file system refuses the file names of: $path"
      return 0
    fi
    if [[ "$mode" == worktree ]]; then
      got="$(check "$REPO" --worktree)"
    else
      git -C "$REPO" add -A
      got="$(check "$REPO")"
    fi
    if [[ "$planted" == no ]]; then
      expect "$path: harmless files pass" "0|" "$got"
      continue
    fi
    expect "$path: every kind of secret blocks" "1|$(want_findings "$line")" \
      "${got%%|*}|$(grep -oE '[0-9]+\.txt:[0-9]+: secret .*' <<<"$got" | sort)"
  done
}

TEXT='first line\n'
NUL='MZ\0first line\n'
judge "a normal commit" "$TEXT" 2 kind-
judge "a merge" "$TEXT" 2 kind- merge
judge "worktree mode" "$TEXT" 2 kind- worktree
judge "a file with a NUL byte" "$NUL" 2 kind-
judge "a file with a NUL byte in a merge" "$NUL" 2 kind- merge
judge "a file with a NUL byte in worktree mode" "$NUL" 2 kind- worktree
judge "a file name with spaces" "$TEXT" 2 'a kind '
judge "a file name with spaces in worktree mode" "$TEXT" 2 'a kind ' worktree
judge "a file name with a line break" "$TEXT" 2 $'a\nkind-'
judge "a file name with a line break in worktree mode" "$TEXT" 2 $'a\nkind-' worktree

new_repo
{
  printf 'MZ '
  run_of x 99980
  printf ' %s\n' "$FAKE_GHP"
} >"$REPO/long.txt"
expect "worktree mode: a token deep in one long line of text that starts like a program blocks" \
  "1|long.txt:1: secret or credential pattern: GitHub PAT
$HINT" "$(check "$REPO" --worktree)"

echo "pre-commit-content-kinds: $PASS passed, $FAIL failed"
((FAIL == 0))
