# Engineering conventions

Agent-agnostic engineering standards that no linter can decide for you: the authoring lane of [`standards/`](../README.md), the catalog's reasoning-only tier. Each file owns one concern. A convention that a tool *can* enforce belongs to a component under `../../components/`, not here.

| Convention | Owns |
|---|---|
| [engineering-philosophy.md](engineering-philosophy.md) | the default posture for engineering choices |
| [architecture-and-design.md](architecture-and-design.md) | dependency direction, composition, consistency boundaries, and operational change |
| [domain-driven-design.md](domain-driven-design.md) | tactical patterns and ubiquitous language |
| [glossaries.md](glossaries.md) | where the meaning of a word is written down |
| [naming.md](naming.md) | names for behavior, responsibility, and overloaded terms |
| [identifiers-and-metadata.md](identifiers-and-metadata.md) | permanent identifiers, and keeping changeable facts out of names and paths |
| [configuration-switch-naming.md](configuration-switch-naming.md) | names and values of on/off switches |
| [runtime-matrix.md](runtime-matrix.md) | organization language versions, automation runtimes, and native static-analysis binaries |
| [azure-naming.md](azure-naming.md) | Azure resource names and tags |
| [simpler-code.md](simpler-code.md) | the line-count-versus-clarity tradeoff and its named failure modes |
| [concise-prose.md](concise-prose.md) | removing prose overhead without losing meaning, force, or clarity |
| [design-for-change.md](design-for-change.md) | diff-checkable rules for change impact |
| [code-organization.md](code-organization.md) | sharing from the first use, contract-versus-private surfaces, breaking-change discipline |
| [shareable-artifact-design.md](shareable-artifact-design.md) | anything built to be shared with other consumers |
| [documentation-existence.md](documentation-existence.md) | whether a tracked page may exist at all: upstream of the documentation family |
| [architecture-decision-records.md](architecture-decision-records.md) | where a decision record lives and what it contains |
| [reference-dont-duplicate.md](reference-dont-duplicate.md) | one source of truth per fact |
| [documentation-and-citations.md](documentation-and-citations.md) | citing upstream authorities |
| [source-authority-tiers.md](source-authority-tiers.md) | how much a source is worth; how many sources a claim needs |
| [check-placement.md](check-placement.md) | where an automated check runs: session hook, git hook, or CI |
| [testing-strategy.md](testing-strategy.md) | constraint layering, test-level placement, which tests run when, property-based testing tiers, deterministic seeds, and Layer-2 anti-tautology enforcement |
| [deterministic-artifact-scaffolding.md](deterministic-artifact-scaffolding.md) | which artifact structure a tool writes, and which slots stay with a person or agent |
| [deterministic-work-execution.md](deterministic-work-execution.md) | which sub-work a tool does during a session, and what stays judgment |
| [bulk-mutation.md](bulk-mutation.md) | bounding a many-object create, delete, or change before it runs |
| [session-time-agent-output-trust.md](session-time-agent-output-trust.md) | what an undiffed mid-session agent claim owes its reader, and what the reader owes before acting |
| [progressive-disclosure.md](progressive-disclosure.md) | layering information so a reader pays only for the depth they reach |
| [secrets-lifecycle.md](secrets-lifecycle.md) | rotation, expiry, revocation, and store choice |
| [container-supply-chain.md](container-supply-chain.md) | assurance boundaries for container builds, images, and runtime |
| [github-actions-workflows.md](github-actions-workflows.md) | authoring GitHub Actions workflows |
| [github-api-rate-limits.md](github-api-rate-limits.md) | spending, waiting for and recovering the GitHub API limits that a person's tools share |
| [legacy-and-migration-debt.md](legacy-and-migration-debt.md) | describing the current form, and classifying old paths |
| [enforceability-tiers.md](enforceability-tiers.md) | what a tool decides and what needs judgment; why this directory exists |
