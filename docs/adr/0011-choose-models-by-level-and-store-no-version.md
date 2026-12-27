# Choose models by level, and store no model version

Automation requests a capability level rather than a versioned model ID. Each level maps in [`components/model-routing/levels.json`](../../components/model-routing/levels.json) to an unversioned harness alias that the vendor [advances to newer models](https://code.claude.com/docs/en/model-config#version-history), preventing release churn in repository config. Separating task intent from concrete model versions keeps automation current without routine version bumps.

## Considered options

- **A vendor-facts model catalog.** The earlier approach copied vendor-owned prices and context limits and needed a generator, scheduled job, and tests to stay accurate.
- **Pin exact model versions per level.** Improves run-to-run reproducibility, but requires edits on every model release.

## Consequences

- `frontier` targets the current leading model; because no alias tracks leadership automatically, a maintainer updates [`levels.json`](../../components/model-routing/levels.json) when the leader changes.
- Floating aliases advance without a repository commit or review, and a newer model does not retroactively invalidate earlier review results.
- The [settings schema](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/automation.schema.json) restricts level names to the canonical set while permitting an explicit unversioned `model` override.
