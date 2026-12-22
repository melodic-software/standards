# Ruff

Strict linting and formatting policy for Python. The exported payload is the
root-canonical [`ruff.toml`](../../ruff.toml); it lives at the tool-mandated root
path exactly once, while this component owns its documentation and contract
tests.

Ruff owns lint, formatting, imports, modernization, security heuristics, and
unused-symbol findings. [ty](../ty/README.md) separately owns type correctness. The shared
policy omits `target-version`, allowing each repository's Python floor to drive
syntax modernization. A consumer must declare that floor in the root
`pyproject.toml` `project.requires-python` field; Ruff's
[version inference](https://docs.astral.sh/ruff/configuration/#inferring-the-python-version)
then selects the minimum supported version. Without that declaration, Ruff's
documented fallback applies instead of repository policy.

Managed consumers do not edit `ruff.toml`. A nested Python project may use
Ruff's native `extend` plus `extend-select` and
`extend-per-file-ignores` for additive policy. A repository requiring a
different root policy
[opts out](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)
and owns the whole component locally.

`fixtures/` and `ruff.test.sh` prove lint, format, banned-API, and timezone-aware
datetime rules. Fixtures and tests stay in this source slice and are not
distributed.

For new Python modules and diff-ratcheted consumers that enforce McCabe
complexity (`C901`, max 12) and parameter arity (`PLR0913`, max 5) without
breaking existing synced baselines, the `ruff` component also delivers
[`ruff-complexity.toml`](ruff-complexity.toml) to
`.github/standards/ruff/ruff-complexity.toml` (which extends `../../../ruff.toml`
at the synced location). Pass `--config .github/standards/ruff/ruff-complexity.toml`
or point a nested `ruff.toml`'s `extend` at it. Fix `C901` findings by
extracting cohesive helpers and early returns; fix `PLR0913` by grouping
co-traveling arguments into a typed dataclass or parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape)
rather than adding `# noqa`.
