# Preflight providers

Declarative [`preflight.provider.v1`](https://github.com/melodic-software/gh-preflight#configuration--external-providers-preflightproviderv1) provider manifest ([`manifest.json`](manifest.json)) and thin Node ESM entrypoint ([`provider.mjs`](provider.mjs)) exposing `melodic-software/standards` organization-specific checks to [`gh-preflight`](https://github.com/melodic-software/gh-preflight).

## Registered checks

| Check ID | Profile | Surfaces | Engine |
| --- | --- | --- | --- |
| `runner-roles` | `fast`, `full` | `workflows` | [`check-runner-roles.mjs`](../runner-roles/check-runner-roles.mjs) |
| `vars-registry` | `fast`, `full` | `workflows`, `actions`, `repo-vars` | [`check-vars-registry.mjs`](../configuration-switches/check-vars-registry.mjs) |
| `literal-ban` | `fast`, `full` | `code`, `docs` | [`check-literal-bans.mjs`](../literal-ban-policy/check-literal-bans.mjs) |
| `policy-ratchets` | `fast`, `full` | `code`, `workflows` | [`check-policy-ratchets.mjs`](../policy-ratchets/check-policy-ratchets.mjs) |
| `workflow-policies` | `full` | `workflows` | [`runner-policy.mjs`](../runner-policy/runner-policy.mjs) + [`concurrency-policy.mjs`](../concurrency-policy/concurrency-policy.mjs) |

## Usage

Register [`manifest.json`](manifest.json) in `~/.config/gh-preflight/config.json` (`providerManifests`) or `GH_PREFLIGHT_PROVIDERS`, then run:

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

## Validation

```sh
npm run test:preflight-providers
```
