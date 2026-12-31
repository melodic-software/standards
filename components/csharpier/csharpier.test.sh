#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

cfg='components/csharpier/.csharpierrc.json'
manifest='components/csharpier/dotnet-tools.json'
good='components/csharpier/fixtures/good/Clean.cs'
bad_src='components/csharpier/fixtures/bad/Messy.cs.txt'

assert_file_exists 'canonical .csharpierrc.json exists' "$cfg"
assert_file_exists 'dotnet-tools.json template exists' "$manifest"
assert_file_exists 'good C# fixture exists' "$good"
assert_file_exists 'bad C# fixture exists' "$bad_src"

out="$(node -e '
  const fs = require("node:fs");
  const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const manifest = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  if (cfg.printWidth !== 100 || cfg.useTabs !== false || cfg.tabWidth !== 4 || cfg.endOfLine !== "lf") {
    throw new Error("unexpected .csharpierrc.json values: " + JSON.stringify(cfg));
  }
  const tool = manifest.tools?.csharpier;
  if (manifest.version !== 1 || manifest.isRoot !== true || !tool || !/^\d+\.\d+\.\d+$/u.test(tool.version)) {
    throw new Error("invalid dotnet-tools.json csharpier manifest");
  }
  if (!Array.isArray(tool.commands) || !tool.commands.includes("csharpier") || tool.rollForward !== false) {
    throw new Error("csharpier tool entry must pin commands=[csharpier] and rollForward=false");
  }
' "$cfg" "$manifest" 2>&1)"
assert_exit 'csharpier config and tool manifest satisfy contract' 0 "$?"
assert_silent 'config and manifest validation produced no stderr' "$out"

if command -v csharpier >/dev/null 2>&1; then
  tmp="$(mktemp -d)" || exit 2
  trap 'rm -rf "$tmp"' EXIT
  cp "$cfg" "$tmp/.csharpierrc.json"
  cp "$good" "$tmp/Clean.cs"
  cp "$bad_src" "$tmp/Messy.cs"

  csharpier check "$tmp/Clean.cs" >/dev/null 2>&1
  assert_exit 'csharpier check accepts good fixture' 0 "$?"

  assert_command_fails 'csharpier check rejects unformatted fixture' \
    csharpier check "$tmp/Messy.cs"
else
  skip_case 'csharpier not installed'
fi

[[ $FAILED -eq 0 ]] || exit 1
