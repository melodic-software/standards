# Melodic Software standards

The normative source of shared repository-quality policy and engineering
conventions. Change shared standards here; consuming repositories receive the
result through native references/packages, run-time reads of this repository,
or reviewed synchronization pull requests. A downstream repository owns only its product behavior, project
scope, and explicit local exceptions.

## Ownership boundaries

- This repository owns lint, hygiene, analyzer, text, runtime-pin,
  hook-adapter, and review policy as **org policy choices**: rules binding
  Melodic Software repositories, which it would be wrong to impose on a
  repository we do not control.
- [`melodic-software/claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins)
  owns **agnostic audit tooling**: surfaces any consumer could adopt
  unchanged, whose defaults yield to that consumer's own declared policy where
  one exists. It ships by marketplace version bump, not by sync PR.
  [`standards/README.md`](standards/README.md) records how the `review`
  plugin resolves this repository's criteria.
- [`melodic-software/ci-workflows`](https://github.com/melodic-software/ci-workflows)
  owns reusable GitHub Actions execution.
- the relevant `github-iac` repository owns organization/repository governance
  expressible as infrastructure as code.
- consumers compose these capabilities and own repository-specific behavior.

The accepted architecture is recorded in
[`docs/adr/0001-federated-component-distribution.md`](docs/adr/0001-federated-component-distribution.md),
which establishes the federated control plane, and
[`docs/adr/0002-agnostic-audit-tooling-ownership.md`](docs/adr/0002-agnostic-audit-tooling-ownership.md),
which names the agnostic-audit-tooling owner.

## Repository shape

- `components/<capability>/`: one cohesive source slice per independently
  adoptable capability: documentation, contract tests, fixtures, and any
  package metadata live with the policy they prove.
- root tool configs: canonical files for tools that require or naturally
  discover a repository-root path. They exist exactly once; the corresponding
  component slice documents and tests them. CI and the lefthook remotes read
  the lint configs from this repository at run time instead of a synced copy;
  each component README names its readers.
- `standards/`: reasoning-only engineering, review, and process standards
  that cannot be reduced honestly to deterministic tooling.
- `distribution/`: explicit mappings for exact-file synchronization when no
  native reference mechanism fits.
- `harness/`: shared infrastructure for component contract tests.
- `docs/adr/`: durable, repository-specific architecture decisions.

`biome.jsonc` and `lefthook.yml` are genuine standards-repository adapters:
they add this repository's scope/composition while referencing component
policy. They are not duplicated policy sources.

## Component model

A component is the smallest capability with one normative owner and one update
lifecycle. It may export one file or an atomic group of heterogeneous files.
Tests, fixtures, and maintainer documentation stay upstream unless a consumer
operationally needs them.

Admission, update, and retirement evidence follow the
[`docs/component-lifecycle.md`](docs/component-lifecycle.md) contract. A tool
without a live consumer remains a consumer-local experiment rather than an
orphan catalog component.

`components/runner-policy/` owns the YAML-aware GitHub Actions routing contract:
public work remains hosted, enrolled private jobs name only an approved fleet label,
and every hosted exception and privileged local-routing grant is explicit
machine-readable inventory.

`components/go-analysis/` owns the exact golangci-lint v2 analyzer allowlist and
suppression contract. The root `.golangci.yml` is its canonical exported policy;
reusable execution remains owned by `melodic-software/ci-workflows`.

Delivery preference is: platform control plane, native package/reference,
tool-native extension, exact-file synchronization, then explicit local
ownership. There is no generic templating or partial-merge layer and no
downstream receipt/header bookkeeping. Managed files are read-only downstream;
a reusable change flows upstream first.

## Validation

CI dogfoods every root policy, runs each component's contract tests, validates
the composed Lefthook adapter, and aggregates blocking lanes into `ci-status`.
Locally, install all three pinned Node dependency roots and the Lefthook git
hooks (`.npmrc` sets `ignore-scripts=true`, so `npm ci` installs no hooks):

```bash
npm ci && npm run prepare
npm ci --prefix components/runner-policy
npm ci --prefix distribution
```

Run the local gates with:

```bash
npm run lint:md
npm run lint:hooks
npm run test:lefthook-dotnet
npm run test:runner-policy
npm run lint:runner-policy -- --repository-visibility public
bash harness/shell/run-tests.sh harness/shell/lib.test.sh
```

Individual component tests skip cleanly when their external engine is absent;
CI installs pinned engines and runs the complete suite.

### CI posture

This repository is public, so every `pr-require-checks.yml` job runs on GitHub-hosted
`ubuntu-24.04` under a literal label, with no runner selector. `CI Status` is
the one required status-check context; the org `ci-gate` ruleset requires
nothing else, and lanes are added or removed behind it without touching the
ruleset. Both of those follow from the organization-wide posture, whose
reasoning and measurements are recorded once in the `melodic-software/github-iac`
ADRs 0008 and 0014. Read them there rather than a copy here.

`maintenance-audit-fleet.yml` (daily zizmor, action-pin, and code-review-rules
checks over every org repository in one shared checkout pass) and
`maintenance-audit-pr-convention-pins.yml` fail the run on drift. Only the
zizmor and action-pin checks in `maintenance-audit-fleet.yml` also file an
issue: one per repository whose default branch fails its zizmor audit, opened
in that repository ([fleet sweep](components/zizmor/README.md#fleet-sweep)).
Nothing else here opens, reopens, or maintains a GitHub issue.
No link check reads external URLs: the blocking lychee check is offline-only, over
local files and fragments.
