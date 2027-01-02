# Standards glossary

Repository-level terms for `melodic-software/standards`, following [glossaries](standards/engineering/glossaries.md). Organization automation terms live in [automation-glossary.md](standards/process/automation-glossary.md) and are not duplicated here.

## Terms

### Component

A self-contained, tested quality or governance unit in this repository that owns a declarative **Contract**, **Policy**, validator, or synced file set for one concern.

### Contract

A machine-validated schema or wire shape (such as required sections, fields, or payload structure) that producers and validators must satisfy verbatim. Distinct from a configurable **Policy**, though a **Policy** file may also hold the **Contract** it configures.

### Guidance

An advisory engineering position weighed during design, planning, implementation, or review. Never binding on its own; reviews cite guidance as advisory findings only, unlike a **Standard**.

### Lifecycle phase

The workflow-filename prefix that places a consumer workflow in the delivery lifecycle (owned by the GitHub Actions naming vocabulary). Distinct from an automation [Stage](standards/process/automation-glossary.md#stage).

Avoid: stage (for workflow filename prefixes).

### Locally owned

A **Component** whose files a **Target** repository maintains itself instead of receiving synced copies, recorded with a rationale so distribution skips it rather than overwriting local customizations.

### Managed

A **Component** whose files are delivered byte-for-byte from this repository to a **Target** repository through distribution sync.

### Policy

A configurable organization rule set (such as severity levels, allowlists, exclusions, or lifecycle rules) enforced across repositories. Distinct from a fixed structural **Contract**.

### Standard

A binding organization rule enforced across repositories by deterministic tooling, CI gates, or required review checks. Distinct from advisory **Guidance**.

### Target

A repository enrolled in distribution sync to receive **Managed** components or declare **Locally owned** components.
