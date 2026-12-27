# Standards glossary

Repository-level terms for `melodic-software/standards`, following [glossaries](standards/engineering/glossaries.md). Organization automation terms (`Capability`, `Checkpoint`, `Effect`, `Harness`, `Lane`, `Leg`, `Provider`, and `Stage`) live in [automation-glossary.md](standards/process/automation-glossary.md) and are not duplicated here.

## Terms

### Component

A self-contained, tested quality or governance unit in this repository that owns a declarative contract, validator, or synced file set for one concern.

### Guidance

An advisory engineering position weighed during design, planning, implementation, or review. Never binding on its own; reviews cite guidance as advisory findings only, unlike a **Standard**.

### Lifecycle phase

The workflow-filename prefix that places a consumer workflow in the delivery lifecycle (owned by the GitHub Actions naming vocabulary). Distinct from an automation [Stage](standards/process/automation-glossary.md#stage).

Avoid: stage (for workflow filename prefixes).

### Locally owned

A **Component** whose files a **Target** repository maintains itself instead of receiving synced copies, recorded with a rationale so distribution skips it rather than overwriting local customizations.

### Managed

A **Component** whose files are delivered byte-for-byte from this repository to a **Target** repository through distribution sync; hand-editing a managed copy in a target pull request fails the managed-files guard.

### Ratchet

A policy check that blocks new violations or regressions while optionally allowing documented, bounded legacy exceptions to be burned down over time.

### Standard

A binding organization rule enforced across repositories by deterministic tooling, CI gates, or required review checks. Distinct from advisory **Guidance**.

### Target

A repository enrolled in distribution sync to receive **Managed** components or declare **Locally owned** components.
