#!/bin/sh
src=$0
case "$src" in
  *\\*) src=$(printf '%s\n' "$src" | tr '\134' '/') ;;
  *) ;;
esac
case "$src" in
  */info/lefthook-remotes/*) ;;
  *) exit 0 ;;
esac
command -v gitleaks >/dev/null 2>&1 || {
  echo 'standards-gitleaks: gitleaks is not on PATH. Install it: https://github.com/gitleaks/gitleaks#installing, then commit again. Not a fix: skipping the secret scan.' >&2
  exit 1
}
standards_root=${src%/.lefthook/pre-commit/*}
config="$standards_root/.gitleaks.toml"
if [ -f .gitleaks.toml ]; then config=.gitleaks.toml; fi
LEAKS_FOUND=3
gitleaks git --pre-commit --staged --no-banner --redact --config "$config" \
  --exit-code "$LEAKS_FOUND" --report-path - --report-format template \
  --report-template "$standards_root/components/gitleaks/findings.tmpl"
status=$?
case "$status" in
  0) exit 0 ;;
  "$LEAKS_FOUND")
    cat >&2 <<'EOT'
standards-gitleaks: each finding above is a possible secret in the staged changes, with its file, line, rule and fingerprint.
Fix: delete the secret, and rotate it if it was ever pushed or shared.
Verified false positive: put "gitleaks:allow false-positive: <why>" in a comment on that line, or add the fingerprint to .gitleaksignore with "# false-positive: <why>: <link to the evidence>" directly above it.
Both clear only standards-gitleaks. The guardrails content scan ignores both, so if it also reports the line, change the text.
Not a fix: either one on a real secret, or a looser .gitleaks.toml.
EOT
    ;;
  *)
    echo "standards-gitleaks: gitleaks did not finish the scan (exit $status). Fix: correct what it reports above, such as an error in .gitleaks.toml. Not a fix: skipping the secret scan." >&2
    ;;
esac
exit 1
