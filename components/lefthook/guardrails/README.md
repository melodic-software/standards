# Guardrails git hooks

The scripts behind [`guardrails.yaml`](../guardrails.yaml): a content scan for
secrets and machine-specific paths at pre-commit and pre-push, and a commit
subject check at commit-msg. No git config key turns them off.

## Clearing a content scan finding

- **Secret:** delete it, read it from the environment or a secret store, and
  rotate it if it was ever pushed or shared.
- **Text that only looks like a secret:** use a placeholder the pattern does not
  match. Nothing exempts one line: `gitleaks:allow` and `.gitleaksignore` work
  only in the [other scan](../../gitleaks/README.md#two-layers).
- **Machine-specific path:** use a portable path or an environment variable. A
  file that must hold such paths can be listed, as `<path><TAB><reason>`, in the
  repository's `docs/conventions/guardrails-content-exempt.tsv`. The scan reads
  that list from the default branch, and it never exempts a secret.

## Changing a secret pattern

Edit the rule in both [`gitleaks-content.toml`](gitleaks-content.toml) and
[`secret-patterns.sh`](secret-patterns.sh). `secret-patterns.test.sh` fails when
they differ.

## Commit subject pattern

The repository's own `subject_pattern` wins, then a personal one in
`docs/conventions/source-control.local.yaml`. With neither, the hook uses the
organization's [`commit-convention.yml`](../../commit-convention/commit-convention.yml).
