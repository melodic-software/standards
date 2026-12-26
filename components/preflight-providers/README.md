# Preflight providers

Declarative [`preflight.provider.v1`](https://github.com/melodic-software/gh-preflight#configuration--external-providers-preflightproviderv1) provider manifest ([`manifest.json`](manifest.json)) and thin Node ESM entrypoint ([`provider.mjs`](provider.mjs)) exposing `melodic-software/standards` organization-specific checks to [`gh-preflight`](https://github.com/melodic-software/gh-preflight).

## Registered checks

| Check ID | Profile | Surfaces | Engine |
| --- | --- | --- | --- |
| `runner-roles` | `fast`, `full` | `workflows` | [`check-runner-roles.mjs`](../runner-roles/check-runner-roles.mjs) |
| `vars-registry` | `fast`, `full` | `workflows`, `actions`, `repo-vars` | [`check-vars-registry.mjs`](../configuration-switches/check-vars-registry.mjs) |
| `literal-ban` | `fast`, `full` | `code`, `docs` | [`check-literal-bans.mjs`](../literal-ban-policy/check-literal-bans.mjs) |
| `policy-ratchets` | `fast`, `full` | `code`, `workflows` | [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs) |
| `workflow-policies` | `fast`, `full` | `workflows` | [`runner-policy.mjs`](../runner-policy/runner-policy.mjs) + [`concurrency-policy.mjs`](../concurrency-policy/concurrency-policy.mjs) |
| `naming-lint` | `fast`, `full` | `workflows`, `actions`, `yaml` | [`naming-lint.mjs`](../github-actions-conventions/naming-lint.mjs) |
| `managed-files-guard` | `fast`, `full` | `all` | [`managed-files-guard.mjs`](managed-files-guard.mjs) (uses [`dest-paths.mjs`](../../distribution/dest-paths.mjs) / [`dest-paths.json`](../../distribution/dest-paths.json)) |
| `merge-risk` | `fast`, `full` | `all` | [`merge-risk.mjs`](merge-risk.mjs) (delegates to `ci-workflows` `preview-merge-risk.ts` + `policy-matrix.ts`) |
| `glossary-policy` | `fast`, `full` | `docs`, `glossaries` | [`check-glossaries.mjs`](../glossary-policy/check-glossaries.mjs) |

## Usage

Install dependencies inside the `melodic-software/standards` checkout once (`npm ci`, required for `runner-roles`, `workflow-policies`, and `naming-lint`), register [`manifest.json`](manifest.json) in `~/.config/gh-preflight/config.json` (`providerManifests`) or `GH_PREFLIGHT_PROVIDERS`, then run:

```sh
gh preflight describe
gh preflight check --changed
```

Direct wire-protocol invocation:

```sh
node components/preflight-providers/provider.mjs describe --repo .
printf '%s\n' .github/workflows/pr-require-checks.yml | \
  node components/preflight-providers/provider.mjs check --repo . --check runner-roles --files-stdin
```

## Provider defaults

- `runner-roles`: resolves repository visibility from `--visibility` or `CI_REPOSITORY_VISIBILITY` / `PREFLIGHT_VISIBILITY`. When unset, unconditional role violations fail closed (`error`) while public-only platform-label checks report `warning`.
- `policy-ratchets`: resolves the default comparison base (`origin/HEAD`, `origin/main`, `origin/master`, `main`, `master`, `HEAD`) when `--base` is omitted (`preflight.provider.v1` does not expand a base-ref token). For stacked branches targeting a non-default base, pass `--base <ref>` directly to `provider.mjs` or `--base-ref <ref>` to [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs).
- `naming-lint`: runs [`naming-lint.mjs`](../github-actions-conventions/naming-lint.mjs) in `enforcing` mode, resolving `owner/name` from `PREFLIGHT_REPOSITORY` or `git remote get-url origin` for repo-scoped exemptions and filtering diagnostics to changed workflow, action, and YAML files (or all findings when `.github/naming-lint.json` changes).
- `managed-files-guard`: resolves target ownership from `PREFLIGHT_REPOSITORY` or `git remote get-url origin` against the zero-dependency [`distribution/dest-paths.json`](../../distribution/dest-paths.json) index; blocks hand-edits to sync-managed paths, unmanaged `.github/ISSUE_TEMPLATE/*` forms, and broken `melodic-software/standards` links in `automation.json` / `docs/conventions/source-control.yaml`, and cleanly no-ops (0 findings) in `melodic-software/standards` itself, unlisted repositories, or environments without a sync manifest.
- `merge-risk`: advisory-only (`info`/`warning`, never blocks) upfront preview of `HOLD_PATH_FLOOR`, `escalateOn` (`security-path`, `billing`), and `blastRadius` (`irreversible-live-prod`, `trust-root-control-plane`) rules. Probes `PREFLIGHT_CI_WORKFLOWS_DIR`, `CI_WORKFLOWS_DIR`, or a sibling `melodic-software/ci-workflows` checkout so patterns stay single-sourced with zero duplication; skips cleanly with an `info` diagnostic when `ci-workflows` is not cloned locally.
- `glossary-policy`: validates `GLOSSARY.md`, `GLOSSARY-MAP.md`, and configured `additionalGlossaryPaths` against [`components/glossary-policy/policy.json`](../glossary-policy/policy.json) plus optional `docs/conventions/domain-driven-design.yaml` and `.github/glossary-policy.json` overrides, scoping findings to changed glossaries and linked Markdown files (or repo-wide on map/config changes).

## Validation

```sh
npm run test:preflight-providers
```
