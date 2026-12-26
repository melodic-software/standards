#!/usr/bin/env bash
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && printf '%s\n' "$PWD")"
# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$HERE/../lib/git-hooks-test-helpers.sh"
# shellcheck source=hook-stdin.sh
source "$HERE/hook-stdin.sh"

resolve_timeout() {
  env -u HOOK_STDIN_READ_TIMEOUT -u CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT "$@" \
    bash -c 'source "$1"; hook::resolve_read_timeout_to out; printf "%s" "$out"' _ "$HERE/hook-stdin.sh"
}

expect "default timeout is 2 when no env var is set" "2" "$(resolve_timeout)"
expect "CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT fallback applies when generic var is unset" "5" \
  "$(resolve_timeout CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT=5)"
expect "HOOK_STDIN_READ_TIMEOUT applies when set alone" "7" \
  "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT=7)"
expect "HOOK_STDIN_READ_TIMEOUT takes precedence over CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT" "3" \
  "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT=3 CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT=9)"
expect "empty HOOK_STDIN_READ_TIMEOUT falls back to CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT" "6" \
  "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT="" CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT=6)"
expect "invalid HOOK_STDIN_READ_TIMEOUT falls back to default 2" "2" \
  "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT=bogus CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT=6)"
expect "zero HOOK_STDIN_READ_TIMEOUT falls back to default 2" "2" \
  "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT=0)"

if hook::read_supports_fractional_timeout; then
  expect "fractional HOOK_STDIN_READ_TIMEOUT is accepted on bash >= 4" "0.25" \
    "$(resolve_timeout HOOK_STDIN_READ_TIMEOUT=0.25)"
fi

payload="$(env -u CLAUDE_PLUGIN_OPTION_STDIN_READ_TIMEOUT HOOK_STDIN_READ_TIMEOUT=1 \
  bash -c 'source "$1"; hook::buffer_stdin' _ "$HERE/hook-stdin.sh" <<<'{"ok":true}')"
expect "hook::buffer_stdin reads JSON cleanly with HOOK_STDIN_READ_TIMEOUT" '{"ok":true}' "$payload"

echo "hook-stdin: $PASS passed, $FAIL failed"
((FAIL == 0))
