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

R_BOM="$TMP/r-bom"
make_repo "$R_BOM"
mkdir -p "$R_BOM/config"
: >"$R_BOM/config/.gitkeep"
printf '\357\273\277{"conventions":{"home":"config"}}\n' >"$R_BOM/automation.json"

R_BAD="$TMP/r-bad"
make_repo "$R_BAD"
printf '{"conventions":{"home":"config",}}\n' >"$R_BAD/automation.json"

for tool in jq node python3; do
  tool_bin="$(command -v "$tool" 2>/dev/null || true)"
  [[ -n "$tool_bin" ]] || continue
  bin_dir="$TMP/bin-$tool"
  mkdir -p "$bin_dir"
  ln -sf "$tool_bin" "$bin_dir/$tool"
  for t in bash git dirname mktemp rm cat mkdir realpath; do
    tp="$(command -v "$t" 2>/dev/null)" && [[ -n "$tp" ]] && ln -sf "$tp" "$bin_dir/$t"
  done
  out="$(PATH="$bin_dir" bash "$SUT" --root "$R1" 2>/dev/null)"
  rc=$?
  assert_eq "$tool: valid string rc" "0" "$rc"
  assert_eq "$tool: valid string stdout" "config" "$out"
  out="$(PATH="$bin_dir" bash "$SUT" --root "$R2" 2>/dev/null)"
  rc=$?
  assert_eq "$tool: null home preserves exit 1" "1" "$rc"
  err="$(PATH="$bin_dir" bash "$SUT" --root "$R3" 2>&1 >/dev/null)"
  rc=$?
  assert_eq "$tool: non-string fails closed" "3" "$rc"
  out="$(PATH="$bin_dir" bash "$SUT" --root "$R_BOM" 2>/dev/null)"
  rc=$?
  assert_eq "$tool: BOM-prefixed automation.json rc" "0" "$rc"
  assert_eq "$tool: BOM-prefixed automation.json stdout" "config" "$out"
  err="$(PATH="$bin_dir" bash "$SUT" --root "$R_BAD" --explain 2>&1 >/dev/null)"
  rc=$?
  assert_eq "$tool: malformed JSON fails closed" "3" "$rc"
  assert_contains "$tool: malformed JSON explain state" "automation.json: unparsed" "$err"
done

R_PROJ="$TMP/r-proj"
R_AGENT="$TMP/r-agent"
R_CLAUDE="$TMP/r-claude"
R_CWD="$TMP/r-cwd"
for pair in "$R_PROJ:proj-home" "$R_AGENT:agent-home" "$R_CLAUDE:claude-home" "$R_CWD:cwd-home"; do
  rdir="${pair%%:*}"
  hdir="${pair#*:}"
  make_repo "$rdir"
  mkdir -p "$rdir/$hdir"
  : >"$rdir/$hdir/.gitkeep"
  printf '{"conventions":{"home":"%s"}}\n' "$hdir" >"$rdir/automation.json"
done

out="$(cd "$R_CWD" && env -u PROJECT_ROOT -u AGENT_WORKSPACE_DIR -u CLAUDE_PROJECT_DIR \
  AGENT_WORKSPACE_DIR="$R_AGENT" CLAUDE_PROJECT_DIR="$R_CLAUDE" \
  bash "$SUT" --root "$R1" 2>/dev/null)"
assert_eq "--root overrides all root env vars rc" "0" "$?"
assert_eq "--root overrides all root env vars stdout" "config" "$out"

out="$(cd "$R_CWD" && env -u PROJECT_ROOT -u AGENT_WORKSPACE_DIR -u CLAUDE_PROJECT_DIR \
  PROJECT_ROOT="$R_PROJ" AGENT_WORKSPACE_DIR="$R_AGENT" CLAUDE_PROJECT_DIR="$R_CLAUDE" \
  bash "$SUT" 2>/dev/null)"
assert_eq "AGENT_WORKSPACE_DIR beats CLAUDE_PROJECT_DIR and ignores PROJECT_ROOT rc" "0" "$?"
assert_eq "AGENT_WORKSPACE_DIR beats CLAUDE_PROJECT_DIR and ignores PROJECT_ROOT stdout" "agent-home" "$out"

out="$(cd "$R_CWD" && env -u PROJECT_ROOT -u AGENT_WORKSPACE_DIR -u CLAUDE_PROJECT_DIR \
  AGENT_WORKSPACE_DIR="" CLAUDE_PROJECT_DIR="$R_CLAUDE" \
  bash "$SUT" 2>/dev/null)"
assert_eq "CLAUDE_PROJECT_DIR fallback resolves when AGENT_WORKSPACE_DIR is empty rc" "0" "$?"
assert_eq "CLAUDE_PROJECT_DIR fallback resolves when AGENT_WORKSPACE_DIR is empty stdout" "claude-home" "$out"

out="$(cd "$R_CWD" && env -u PROJECT_ROOT -u AGENT_WORKSPACE_DIR -u CLAUDE_PROJECT_DIR \
  PROJECT_ROOT="$R_PROJ" \
  bash "$SUT" 2>/dev/null)"
assert_eq "cwd fallback ignores generic PROJECT_ROOT when agent vars are unset rc" "0" "$?"
assert_eq "cwd fallback ignores generic PROJECT_ROOT when agent vars are unset stdout" "cwd-home" "$out"

bash "$SUT" --in-work-tree 2>/dev/null
assert_eq "--in-work-tree without --root is a usage error" "2" "$?"
mkdir "$TMP/no-repository"
bash "$SUT" --root "$TMP/no-repository" 2>/dev/null
assert_eq "a folder outside a work tree is refused" "5" "$?"
bash "$SUT" --root "$TMP/no-repository" --in-work-tree 2>/dev/null
assert_eq "--in-work-tree takes the word of the caller" "1" "$?"

echo "PASS=$PASS FAIL=$FAIL"
((FAIL == 0))
