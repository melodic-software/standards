#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

cfg='.hadolint.yaml'
good='components/hadolint/fixtures/good/Dockerfile'
bad_src='components/hadolint/fixtures/bad/Dockerfile.txt'

assert_file_exists 'root-canonical .hadolint.yaml exists' "$cfg"
assert_file_exists 'good Dockerfile fixture exists' "$good"
assert_file_exists 'bad Dockerfile fixture exists' "$bad_src"

out="$(node -e '
  const fs = require("node:fs");
  const { parse } = require("yaml");
  const doc = parse(fs.readFileSync(process.argv[1], "utf8"));
  if (doc["failure-threshold"] !== "warning") {
    throw new Error("expected failure-threshold: warning");
  }
  const ignored = Array.isArray(doc.ignored) ? doc.ignored : [];
  for (const code of ["DL3008", "DL3018"]) {
    if (!ignored.includes(code)) throw new Error("expected ignored to include " + code);
  }
  if (ignored.includes("DL3006")) {
    throw new Error("DL3006 must stay enforced, not ignored");
  }
  const registries = Array.isArray(doc.trustedRegistries) ? doc.trustedRegistries : [];
  for (const reg of ["docker.io", "ghcr.io", "mcr.microsoft.com"]) {
    if (!registries.includes(reg)) throw new Error("missing trusted registry " + reg);
  }
' "$cfg" 2>&1)"
assert_exit '.hadolint.yaml enforces DL3006, ignores DL3008/DL3018, and restricts registries' 0 "$?"
assert_silent '.hadolint.yaml schema check produced no stderr' "$out"

if command -v hadolint >/dev/null 2>&1; then
  tmp="$(mktemp -d)" || exit 2
  trap 'rm -rf "$tmp"' EXIT
  cp "$bad_src" "$tmp/Dockerfile"

  hadolint --config "$cfg" "$good" >/dev/null 2>&1
  assert_exit 'hadolint accepts good Dockerfile fixture' 0 "$?"

  lint_out="$(hadolint --config "$cfg" "$tmp/Dockerfile" 2>&1)"
  assert_nonzero 'hadolint rejects unpinned FROM (DL3006)' "$?"
  assert_contains 'hadolint reports DL3006 on untagged FROM' "$lint_out" 'DL3006'
  assert_not_contains 'hadolint ignores DL3008 apt-get version pinning' "$lint_out" 'DL3008'
else
  skip_case 'hadolint not installed'
fi

[[ $FAILED -eq 0 ]] || exit 1
