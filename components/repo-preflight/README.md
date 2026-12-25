# Repo preflight

Capability-based, single-responsibility local preflight engine powering `describe`, `pr`, and
batched change-scoped `check` runs across repositories without duplicating CI policy rules.

## Architecture

- [`contracts.mjs`](contracts.mjs): `PreflightCheck` capability contract
  (`{ id, profiles, surfaces, matchFiles, probeCapability, describe, run }`) and normalized
  `Diagnostic` schema (`{ checkId, severity, file, line, message, remediation }`).
- [`registry.mjs`](registry.mjs): Declarative adapter registry supporting `--profile=fast|full`,
  `--only`, and `--skip` with zero hardcoded tool branches in the dispatcher.
- [`adapters/`](adapters): Thin single-responsibility adapters delegating directly to canonical
  `standards` engines (`pr-contract`, `runner-roles`, `actions-lock`, `vars-registry`,
  `literal-ban`, `policy-ratchets`, `line-endings`, plus capability-probed optional adapters
  `ast-grep`, `powershell-analyzer`, `workflow-policies`, and `zizmor`).
- [`runner.mjs`](runner.mjs): Discovers changed files (`git diff --name-only <base>...HEAD` +
  unstaged + staged + untracked), matches relevant adapters only, and runs matched checks in
  parallel in one batched invocation.
- [`cli.mjs`](cli.mjs): Unified entrypoint exposing `describe`, `pr`, and `check`.

## Usage

```sh
node components/repo-preflight/cli.mjs describe --repo .
node components/repo-preflight/cli.mjs pr --title "feat: example" --body-file pr.md --repo .
node components/repo-preflight/cli.mjs check --changed --profile fast --repo .
```

## Validation

```sh
node --test components/repo-preflight/repo-preflight.test.mjs
```
