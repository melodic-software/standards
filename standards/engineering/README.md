# Engineering conventions

Agent-agnostic engineering standards that no linter can decide for you: the authoring lane of [`standards/`](../README.md), the catalog's reasoning-only tier. Each file owns one concern. Where a convention *can* be mechanically enforced, it belongs to a component under `../../components/`, not here; `enforceability-tiers.md` explains the split.

| Convention | Owns |
|---|---|
| [engineering-philosophy.md](engineering-philosophy.md) | the default posture: explicit, fail-fast, resilient, idempotent, simple, cross-platform, cosmetic findings as real work |
| [architecture-and-design.md](architecture-and-design.md) | dependency direction, vertical slices, composition, result-modeling, consistency boundaries, extension points, no-outage operational change |
| [domain-driven-design.md](domain-driven-design.md) | tactical patterns (entities, value objects, aggregates, repositories) and ubiquitous language |
| [glossaries.md](glossaries.md) | where the meaning of a word is written down: names, places and format of glossary files, what stays out, and pruning |
| [naming.md](naming.md) | verbose behavior-naming, name-by-responsibility, disambiguating overloaded terms |
| [configuration-switch-naming.md](configuration-switch-naming.md) | on/off switch names and values: `_DISABLED` for default-on opt-outs and provider circuit breakers, `_ENABLED` for default-off and fail-closed automation brakes, exact lowercase `"true"` / `"false"` |
| [runtime-matrix.md](runtime-matrix.md) | normative organization language versions, automation runtimes, and consumed native static-analysis binaries |
| [azure-naming.md](azure-naming.md) | Azure resource names and tags: token values, per-type patterns, the isolation-class, nonsecret-placement and fleet rules |
| [simpler-code.md](simpler-code.md) | the line-count-versus-clarity tradeoff and its named failure modes |
| [concise-prose.md](concise-prose.md) | removing prose overhead without losing meaning, force, or clarity |
| [design-for-change.md](design-for-change.md) | diff-checkable rules for change impact: hiding volatile decisions, local reversals, slices, injection, configuration, and when each GoF pattern fits |
| [code-organization.md](code-organization.md) | sharing at the second consumer, contract-versus-private surfaces, breaking-change discipline |
| [shareable-artifact-design.md](shareable-artifact-design.md) | consumer-agnostic behavior, externalized configuration, consumer tiers, explicit adoption for anything built to be shared |
| [documentation-existence.md](documentation-existence.md) | whether a tracked page may exist at all: the admission test upstream of the documentation family, and the Markdown files a repository keeps |
| [architecture-decision-records.md](architecture-decision-records.md) | where an architecture decision record lives, what it contains, and that a record in the folder is in force |
| [reference-dont-duplicate.md](reference-dont-duplicate.md) | one source of truth per fact; cite, never recap; consolidation doctrine (key tests T1–T6) |
| [documentation-and-citations.md](documentation-and-citations.md) | citing upstream authorities; read-on-demand over snapshots |
| [source-authority-tiers.md](source-authority-tiers.md) | how much a source is worth; how many sources a claim needs |
| [check-placement.md](check-placement.md) | where an automated check runs (session hook, git hook, CI) by coverage, measured cost and what its output reaches |
| [deterministic-artifact-scaffolding.md](deterministic-artifact-scaffolding.md) | stable artifact structure in deterministic mechanisms; judgment-bearing slots stay human- or agent-owned |
| [deterministic-work-execution.md](deterministic-work-execution.md) | session-time tool execution for deterministic sub-work; judgment remains human- or agent-owned |
| [bulk-mutation.md](bulk-mutation.md) | bounding a many-object create, delete, or change before it runs: scope sets blast radius, count first, unattended runs still need consent |
| [session-time-agent-output-trust.md](session-time-agent-output-trust.md) | what an undiffed mid-session agent claim owes its reader, and what the reader owes before acting |
| [progressive-disclosure.md](progressive-disclosure.md) | layering information so a reader pays only for the depth they reach |
| [secrets-lifecycle.md](secrets-lifecycle.md) | rotation cadence, issuer-enforced expiry, rotate-then-purge, revocation on exposure, store choice by key owner |
| [container-supply-chain.md](container-supply-chain.md) | Dockerfile, build-context, image-scanning, artifact-identity, and runtime assurance boundaries |
| [github-actions-workflows.md](github-actions-workflows.md) | workflow dependency lockfiles (`actions.lock`), `uses: $/...`, `parallel:` steps, and `upload-artifact@v7` `archive: false` naming |
| [legacy-and-migration-debt.md](legacy-and-migration-debt.md) | describing the current form; the exposure classifier for old paths |
| [enforceability-tiers.md](enforceability-tiers.md) | deterministic vs detect-then-judge vs reasoning-only; why this directory exists |
