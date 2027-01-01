# Cloud environment

Canonical setup script ([`setup.sh`](setup.sh)) for Melodic Software's shared cloud development environment. Installs harness-agnostic toolchains (.NET SDK, Node 24, `gh` + pinned extensions, `shfmt`, PowerShell), the [git hook tools](#git-hooks) and helper CLIs (`vault-exec`, `pages-publish`) into the warm filesystem snapshot, and the [global agent instructions](#global-agent-instructions) and [settings](#global-agent-settings).

## Bootstrap (paste into the environment's setup script field)

```bash
#!/bin/bash
curl -fsSL https://raw.githubusercontent.com/melodic-software/standards/main/components/cloud-environment/setup.sh \
  -o /tmp/melodic-env-setup.sh && bash /tmp/melodic-env-setup.sh
exit 0
```

## Set up an account

Do this once for each claude.ai account. One environment per account is enough: it [belongs to the account](https://code.claude.com/docs/en/cloud-environments#configure-your-environment), serves every repository, and each further one is another place to edit by hand. Add a second one only to isolate sensitive material, or when SDK installs rebuild the cache too often.

1. On [claude.ai/code](https://claude.ai/code), open the environment selector and edit **Default**.
2. Set **Network access** to **Full**. For an account with sensitive material, choose **Limited** instead, keep **Allow package managers** checked, and add these **Allowed domains** for the .NET installer: `aka.ms`, `builds.dotnet.microsoft.com` and `download.visualstudio.microsoft.com`.
3. Leave **Environment variables** empty: [anyone who uses the environment can read them](https://code.claude.com/docs/en/cloud-environments#set-environment-variables).
4. Paste the [bootstrap](#bootstrap-paste-into-the-environments-setup-script-field) into **Setup script** and save.
5. Start a cloud session and check that:
   - `/opt/melodic-env-setup.done` exists. If not, the build stopped early: read `/var/log/melodic-env-setup.log`, then change the setup script field to start it again.
   - `/opt/melodic-env-setup-status.json` lists no degraded tools.
   - `gh --version` prints the [pinned version](#pins-network-prerequisite-and-verification-stamp).
   - `/permissions` lists `Bash(git credential fill*)` as denied: the session uses the shared settings.
   - `echo "$GH_TOKEN"` prints `proxy-injected`, not a token.

## Repo root resolution

Resolves the checkout via `git rev-parse --show-toplevel` (trusted only inside `/home`) before falling back to probing a single git checkout under `/home/<container-user>/<repo>` to read the repository's `global.json` and `.node-version` toolchain pins. Unresolved, ambiguous, or distrusted roots emit a `WARN` and fall back to the fleet toolchain defaults.

## Git hooks

`setup.sh` installs lefthook and the tools that the shared hooks in [`components/lefthook/`](../lefthook/README.md) call, then runs `lefthook install` in each checkout under `/home` that has a `lefthook.yml`. That also fetches the `standards` remote.

- **Sessions from the cached environment have the tools but no hooks.** [Later sessions skip this script](https://code.claude.com/docs/en/cloud-environments#environment-caching) and [start from a fresh clone](https://code.claude.com/docs/en/cloud-environments#what-carries-over-from-your-setup), and a commit there runs no check and says nothing. Run `lefthook install` in the checkout first. Only a step in the repository that runs in every session can close this gap.
- **Versions** are read from their owners at build time, so there is no list to maintain here. `gitleaks`, `shellcheck`, `shfmt`, `editorconfig-checker`, `typos`, `actionlint` and `zizmor` use the version, asset and SHA-256 in the [`ci-workflows`](https://github.com/melodic-software/ci-workflows) action of the same name, installed by its `install-release.sh`. `sqruff` and `hadolint` use the installers of the `check-static-analysis` action there. `golangci-lint` uses the version, SHA-256 and installer of the `install-golangci-lint` action there. `lychee` uses the pin of the `install-lychee` action, `osv-scanner` the pin in `.github/osv-scanner-pin.json` and `check-jsonschema` the hashes in the `requirements.txt` of its action there. `ruff`, `complexipy`, `ty`, `yamllint`, `tombi` and `gdtoolkit` (`gdlint`, `gdformat`) use the versions that `ci-workflows` pins. If `ci-workflows` has a `<tool>-requirements.txt` beside the file that pins `ruff`, `complexipy`, `ty`, `yamllint`, `tombi` or `gdtoolkit`, the tool is installed from it with [hash checking](https://docs.astral.sh/uv/reference/cli/#uv-pip-install--require-hashes). `lefthook`, `markdownlint-cli2`, `ast-grep`, `biome` and `knip` come from this repository's [`package-lock.json`](../../package-lock.json), and `pygments` from the hashes in [`requirements.txt`](../lefthook/comment-lint/requirements.txt). `PSScriptAnalyzer` uses the version of the `ci-workflows` action of the same name. `gawk` and `systemd-analyze` are Ubuntu packages, installed only where the image lacks them. A repository's own `node_modules` copy of Biome or markdownlint-cli2 still comes first.
- **Architecture:** each tool that `install-git-hook-tools.sh` installs comes in its amd64 or arm64 build, as the machine needs. PowerShell, which only `setup.sh` installs, comes from a package that exists for amd64 only. `stylua` and `selene` have no arm64 pin, because `selene` publishes no arm64 build for Linux and the Lua hook needs both; on arm64 they are reported as missing.
- **A tool that a new hook requires** must be installed here too: `setup.test.sh` fails until `setup.sh` installs it or the test says where it comes from.
- **A failed install** prints one line for each missing tool or command and never stops the session. The hook that needs the missing tool then says how to install it. Without lefthook no hook runs at all, so that line names the command that installs it.
- **CI uses the same installer.** [`install-git-hook-tools.sh`](install-git-hook-tools.sh) puts these tools, `gh-actions-lock` and `gh-preflight` into a folder of its own and fails when one of them is missing. It leaves out Go, PowerShell and PSScriptAnalyzer, which the runner image has. With `gh-preflight` as second argument it installs only that extension.
- **Never set a global `core.hooksPath`.** `lefthook install` fails while it is set.

## Global agent instructions

`setup.sh` writes the [global agent instructions](../global-agent-instructions/README.md) to `~/.claude/CLAUDE.md`, because [a cloud session does not get the file of the user's computer](https://code.claude.com/docs/en/cloud-environments#add-personal-preferences-without-committing-to-the-repo). A failed download keeps the last text. Without one, the file tells the agent to read the source or to report the gap.

## Global agent settings

`setup.sh` merges the [global agent settings](../global-agent-settings/README.md) into `~/.claude/settings.json`. Keys that they do not name stay as they are, and deny rules are combined. A failed download changes nothing.

A change arrives when [the cache is rebuilt](https://code.claude.com/docs/en/cloud-environments#environment-caching), after about two days. To get it at once, change the setup script field of the environment.

## Key Vault resolver

[`vault-exec`](vault-exec) (installed mode `0755` to `~/.local/bin/vault-exec` when absent or when the file there is ours, told by the line that prints its usage errors):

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

- **Config:** Read exclusively from Key Vault secret `pages-publish-config` via [`vault-exec`](#key-vault-resolver) with `VAULT_EXEC_VAULT` unset (`KEY=VALUE` lines for `PUBLIC_ENDPOINT`, `PRIVATE_ENDPOINT`, `PUBLIC_TOKEN_SECRET`, `PRIVATE_TOKEN_SECRET`, `PRIVATE_ACCESS_ID_SECRET`, `PRIVATE_ACCESS_KEY_SECRET`). No local file or env-var overrides (`setup.sh` logs a `WARN` and ignores `PAGES_PUBLISH_*`).
- **Pre-upload scan:** Checks raw bytes (minus builder stamp), a host-normalized decoded copy (HTML entities + tag strip; credential match exits `4`), and a wide-decoded copy (extra entities, JSON/JS escapes, home and checkout folders without a trailing slash, and `gitleaks dir`; matches or machine paths/local hostnames route to the private host and drop `--id`). Public HTTP 409 `private-required` retries once as private create.
- **Secrets & transport:** Tokens reach `curl -q --config -` over stdin only (HTTPS only; private Access headers never sent to public host). `vault-exec` parses with `python3 -I`.

## Calling contract

- Every step is best-effort and `setup.sh` always exits `0`.
- Must remain repo-agnostic, harness-agnostic (never installs plugins or agent hooks; the global instructions and settings are the only files of one agent tool), and secret-free. Git hooks are allowed and installed: they belong to the repository and run without any agent tool.

## Pins, network prerequisite, and verification stamp

- **Pinned release assets (amd64 and arm64, SHA-256 verified):**
  - `gh` **2.108.0** (keep in lockstep with `dotfiles` mise and `setup.test.sh`)
  - `github/gh-stack` **0.3.0**
  - `github/gh-actions-lock` **0.5.1**
  - `github/gh-pr-artifact` **0.5.1**
  - `melodic-software/gh-preflight` **0.19.0**
- **Network prerequisite:** **Full** [network access](https://code.claude.com/docs/en/cloud-environments#access-levels), by the owner decision of 2026-08-22 for the one environment that all repositories share. The exception for an account with sensitive material is in [Set up an account](#set-up-an-account).
- **Logs, status JSON & stamp:** Logs to `/var/log/melodic-env-setup.log` (fallback `/tmp`), concatenating parallel tracks after `wait`. Writes a machine-readable degraded-tool summary atomically to `/opt/melodic-env-setup-status.json` (fallback `/tmp/melodic-env-setup-status.json`) recording `{ schemaVersion, scriptVersion, completedAt, logPath, status, degradedCount, degradedTools }` before writing `/opt/melodic-env-setup.done` (fallback `/tmp/melodic-env-setup.done`) last and removing temp installers. Absence of both stamp files means the cache build was interrupted.

## Update lifecycle

- `.NET` (`global.json`) and `Node` (`.node-version`) read the checkout's own manifests; `.node-version` with the Node fallback in `setup.sh` (lockstep-tested in `setup.test.sh`), `gh`, and core `gh` extension pins are updated automatically via `.github/workflows/maintenance-bump-pinned-versions.yml` and `.github/version-bump/policy.yaml`.
- Merged changes take effect on the next snapshot rebuild (when the [environment cache](https://code.claude.com/docs/en/cloud-environments#environment-caching) expires, after roughly two days, or on any trivial edit to the environment's setup script field).
- Rollback: revert and force a rebuild, or temporarily pin a commit SHA in the bootstrap URL.
