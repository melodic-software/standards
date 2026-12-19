# Cloud environment

Canonical setup script ([`setup.sh`](setup.sh)) for Melodic Software's shared Claude Code cloud environment (**Melodic** at claude.ai/code). Installs the union of shared toolchains (.NET SDKs, Node 24, `gh`, `shfmt`, PowerShell) into the warm filesystem snapshot, then hands off to each repo's committed `.claude/cloud-bootstrap.sh`. Fleet setup guide and per-repo templates live in [claude-code-plugins `docs/cloud-fleet-setup.md`](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/cloud-fleet-setup.md).

## Bootstrap (paste into the environment's setup script field)

```bash
#!/bin/bash
curl -fsSL https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/setup.sh \
  -o /tmp/melodic-env-setup.sh && bash /tmp/melodic-env-setup.sh
exit 0
```

## Repo root resolution

Resolves the checkout via `git rev-parse --show-toplevel` (trusted only inside platform checkout directories) before falling back to probing a single git checkout under `/home/<container-user>/<repo>`. Unresolved, ambiguous, or distrusted roots emit a distinct `WARN` rather than masking missing bootstraps.

## Repo bootstrap handoff

After parallel toolchain installs and [plugin install](#plugin-install), runs `<repo>/.claude/cloud-bootstrap.sh` best-effort with `CLAUDE_CODE_REMOTE=true`, `CLAUDE_PROJECT_DIR=<repo>`, and CWD `<repo>`. Missing bootstrap files are a logged no-op.

## Plugin install

Fetches [`.claude-plugin/marketplace.json`](https://github.com/melodic-software/claude-code-plugins/blob/main/.claude-plugin/marketplace.json), derives the settings-shaped fleet list (every plugin with `defaultEnabled` unset or `true`), writes `/opt/melodic-fleet-plugins.json` (fallback `/tmp/melodic-fleet-plugins.json` with `WARN`), registers missing `extraKnownMarketplaces`, and installs enabled plugins (`claude plugin install <id> --scope user -y`, best-effort). Runs before [repo bootstrap](#repo-bootstrap-handoff) so repo deltas in `.claude/settings.json` overlay the snapshot list before Claude Code builds its startup plugin registry (see [cloud-bootstrap](../cloud-bootstrap/README.md)).

## Permission floor

After repo bootstrap, fetches [`claude-permissions.json`](../claude-permissions/claude-permissions.json) and merges `claudePermissions.allow`/`.deny` (removing `withdraw` tombstones from `allow`) atomically into `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json`, preserving all existing keys, rules, mode, and owner. Malformed inputs log a `WARN` and leave the file untouched.

## Key Vault resolver

[`vault-exec`](vault-exec) (installed mode `0755` to `~/.local/bin/vault-exec` when absent or carrying our marker; consumed by [mcp-launcher](../mcp-launcher/README.md)):

```text
vault-exec [--optional] --env NAME=secret-name [--env ...] -- <command> [args...]
```

Reads secrets from `kv-melo-devtools-prod` (override via `VAULT_EXEC_VAULT`) through the cloud environment's `*.vault.azure.net` OAuth client-credentials proxy (never available during setup-script cache builds), injects `NAME`, and `exec`s `<command>`. Retries transport errors and HTTP 408/429/5xx (up to 3×10s within a 45s budget). Exits `1` on failed read (unless `--optional`, which warns and continues) or `2` on bad usage; never prints secret values.

## Page uploader

[`pages-publish`](pages-publish) (installed to `~/.local/bin/pages-publish` with marker check) uploads rendered HTML pages via `PUT <origin>/_upload[/<id>]` and `DELETE <origin>/_upload/<id>`:

```text
pages-publish <file> --visibility public|private [--id <id>]
pages-publish --delete <id> --visibility public|private
```

Prints `{"id":..., "visibility":..., "url":...}` on upload. Exit codes: `0` success, `2` usage, `3` not a regular file under `${TMPDIR:-/tmp}` or missing `<!-- rv-gen:<name> sha256:<64 hex> -->` stamp, `4` credential detected locally or via HTTP 422, `5` missing/invalid Key Vault config, `6` token/HTTP failure.

- **Config:** Read exclusively from Key Vault secret `pages-publish-config` via [`vault-exec`](#key-vault-resolver) with `VAULT_EXEC_VAULT` unset (`KEY=VALUE` lines for `PUBLIC_ENDPOINT`, `PRIVATE_ENDPOINT`, `PUBLIC_TOKEN_SECRET`, `PRIVATE_TOKEN_SECRET`, `PRIVATE_ACCESS_ID_SECRET`, `PRIVATE_ACCESS_KEY_SECRET`). No local file or env-var overrides (`setup.sh` logs a `WARN` and ignores `RENDERED_VIEWS_MD` and `PAGES_PUBLISH_*`).
- **Pre-upload scan:** Checks raw bytes (minus builder stamp), a host-normalized decoded copy (HTML entities + tag strip; credential match exits `4`), and a wide-decoded copy (extra entities, JSON/JS escapes, [path-detection](../path-detection/README.md) bodies, and `gitleaks dir`; matches or machine paths/local hostnames route to the private host and drop `--id`). Public HTTP 409 `private-required` retries once as private create.
- **Secrets & transport:** Tokens reach `curl -q --config -` over stdin only (HTTPS only; private Access headers never sent to public host). `vault-exec` parses with `python3 -I`.

## Rendered-views preference

[`rendered-views-sync`](rendered-views-sync) (installed to `~/.local/bin/rendered-views-sync` and registered as a user `SessionStart` hook for `startup|resume`, 30s timeout) reads Key Vault secret `rendered-views-md` when `CLAUDE_CODE_REMOTE=true` (with `VAULT_EXEC_VAULT` unset) and writes `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/rendered-views.md` if non-empty. Always exits `0`.

## Calling contract (frozen)

- Invokes `<repo>/.claude/cloud-bootstrap.sh` best-effort with `CLAUDE_CODE_REMOTE=true` and `CLAUDE_PROJECT_DIR`.
- Every step is best-effort (`|| true`) and `setup.sh` always exits `0`.
- Frozen interface: never rename entrypoints/env vars or make steps fail-closed; this script is a warm cache, while each repo's bootstrap guarantees correctness.
- Must remain repo-agnostic and secret-free.

## Pins, network prerequisite, and verification stamp

- **Pinned release assets (amd64, SHA-256 verified):**
  - `gh` **2.108.0** (keep in lockstep with `melodic-software/ci-runner` Dockerfile, `dotfiles` mise, and `setup.test.sh`)
  - `github/gh-stack` **0.3.0**
  - `github/gh-actions-lock` **0.5.1**
  - `github/gh-pr-artifact` **0.5.1**
  - `shfmt` **3.14.1** (required by `guardrails`)
- **Network prerequisite:** Custom network access with default package managers enabled plus `dot.net`, `aka.ms`, `builds.dotnet.microsoft.com`, and `download.visualstudio.microsoft.com`.
- **Logs & stamp:** Logs to `/var/log/melodic-env-setup.log` (fallback `/tmp`), concatenating parallel tracks after `wait`. Writes `/opt/melodic-env-setup.done` (fallback `/tmp/melodic-env-setup.done`) last and removes temp installers. Absence of both stamp files means the cache build was interrupted.

## Update lifecycle

- `.NET` (`global.json`) and `Node` (`.node-version`) read the checkout's own manifests (Node fallback is lockstep-tested in `setup.test.sh`); `gh`, core `gh` extensions, and `shfmt` pins are updated automatically via `.github/workflows/maintenance-bump-pinned-versions.yml` and `.github/version-bump/policy.yaml`.
- Merged changes take effect on the next snapshot rebuild (~7-day expiry or any trivial edit to the environment's setup script field).
- Rollback: revert and force a rebuild, or temporarily pin a commit SHA in the bootstrap URL (note catalog, permission floor, and helper binaries still fetch from `main`).
