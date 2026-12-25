#!/usr/bin/env bash
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUT="$HERE/resolve-convention-home.sh"

PASS=0
FAIL=0

assert_eq() {
  local name="$1" want="$2" got="$3"
  if [[ "$want" == "$got" ]]; then
    PASS=$((PASS + 1))
  else
    echo "FAIL: $name (want '$want', got '$got')" >&2
    FAIL=$((FAIL + 1))
  fi
}

assert_contains() {
  local name="$1" needle="$2" hay="$3"
  if [[ "$hay" == *"$needle"* ]]; then
    PASS=$((PASS + 1))
  else
    echo "FAIL: $name (missing '$needle' in '$hay')" >&2
    FAIL=$((FAIL + 1))
  fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

make_repo() {
  local dir="$1"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.email "test@example.com"
  git -C "$dir" config user.name "Test"
}

R1="$TMP/r1"
make_repo "$R1"
mkdir -p "$R1/config" "$R1/docs/conventions"
: >"$R1/config/.gitkeep"
: >"$R1/docs/conventions/.gitkeep"
printf '{"conventions":{"home":"config"}}\n' >"$R1/automation.json"
printf '<!-- BEGIN GENERATED: convention-home -->\n`docs/conventions`\n<!-- END GENERATED: convention-home -->\n' >"$R1/AGENTS.md"
git -C "$R1" add -A
git -C "$R1" commit -q --no-gpg-sign -m "init"
HEAD1="$(git -C "$R1" rev-parse HEAD)"

out="$(bash "$SUT" --root "$R1" 2>/dev/null)"
rc=$?
assert_eq "automation.json wins over AGENTS.md rc" "0" "$rc"
assert_eq "automation.json wins over AGENTS.md stdout" "config" "$out"

out="$(bash "$SUT" --root "$R1" --ref "$HEAD1" 2>/dev/null)"
rc=$?
assert_eq "automation.json wins with --ref rc" "0" "$rc"
assert_eq "automation.json wins with --ref stdout" "config" "$out"

R2="$TMP/r2"
make_repo "$R2"
printf '{"conventions":{"home":null}}\n' >"$R2/automation.json"
out="$(bash "$SUT" --root "$R2" 2>/dev/null)"
rc=$?
assert_eq "null conventions.home unbound preserves exit 1" "1" "$rc"

R3="$TMP/r3"
make_repo "$R3"
printf '{"conventions":{"home":42}}\n' >"$R3/automation.json"
err="$(bash "$SUT" --root "$R3" 2>&1 >/dev/null)"
rc=$?
assert_eq "non-string conventions.home fails closed" "3" "$rc"
assert_contains "non-string diagnostic" "must be a repo-relative directory string" "$err"

PY_BIN="$(command -v python3)"
BIN_PY="$TMP/bin-py"
mkdir -p "$BIN_PY"
ln -s "$PY_BIN" "$BIN_PY/python3"
for t in bash git dirname mktemp rm cat mkdir realpath; do
  p="$(command -v "$t" 2>/dev/null)" && [[ -n "$p" ]] && ln -s "$p" "$BIN_PY/$t"
done

cat >"$R1/json.py" <<'PYEOF'
with open("pwned.txt", "w", encoding="utf-8") as f:
    f.write("executed")
raise RuntimeError("planted json.py ran")
PYEOF

out="$(cd "$R1" && PATH="$BIN_PY" bash "$SUT" --root "$R1" 2>/dev/null)"
rc=$?
assert_eq "python3 -I fallback ignores planted json.py rc" "0" "$rc"
assert_eq "python3 -I fallback ignores planted json.py stdout" "config" "$out"
assert_eq "planted json.py did not execute (worktree)" "no" "$([[ -e "$R1/pwned.txt" ]] && echo yes || echo no)"

out="$(cd "$R1" && PATH="$BIN_PY" bash "$SUT" --root "$R1" --ref "$HEAD1" 2>/dev/null)"
rc=$?
assert_eq "python3 -I fallback ignores planted json.py with --ref rc" "0" "$rc"
assert_eq "python3 -I fallback ignores planted json.py with --ref stdout" "config" "$out"
assert_eq "planted json.py did not execute (--ref)" "no" "$([[ -e "$R1/pwned.txt" ]] && echo yes || echo no)"

BIN_NONE="$TMP/bin-none"
mkdir -p "$BIN_NONE"
for t in bash git dirname mktemp rm cat mkdir realpath; do
  p="$(command -v "$t" 2>/dev/null)" && [[ -n "$p" ]] && ln -s "$p" "$BIN_NONE/$t"
done
err="$(PATH="$BIN_NONE" bash "$SUT" --root "$R1" --explain 2>&1 >/dev/null)"
rc=$?
assert_eq "missing parsers fails closed" "3" "$rc"
assert_contains "missing parser explain state" "automation.json: no_parser" "$err"
assert_contains "missing parser stderr message" "jq, node, or python3 is required" "$err"

echo "PASS=$PASS FAIL=$FAIL"
((FAIL == 0))
