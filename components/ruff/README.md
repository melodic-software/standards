# Ruff

Strict linting and formatting policy for Python. The exported payload is the
root-canonical [`ruff.toml`](../../ruff.toml); it lives at the tool-mandated root
path exactly once, while this component owns its documentation and contract
tests.

Ruff owns lint, formatting, imports, modernization, security heuristics, and
unused-symbol findings. [ty](../ty/README.md#type-checker-choice) states which
tool owns type correctness. The shared policy omits `target-version`, allowing
each repository's Python floor to drive syntax modernization. A consumer must
declare that floor in the root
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

`ruff.toml` sets the complexity (`C901`) and argument-count (`PLR0913`) limits
but does not select the two rules, so a plain `ruff check` ignores them. The
shared static-analysis check in `ci-workflows` and the
`standards-lint-python` hook select them; the hook reads whole staged files, so
it also reports older findings. The `ruff` component also delivers
[`ruff-complexity.toml`](ruff-complexity.toml), a preset that extends
the synced root `ruff.toml` and selects both rules, to
`.github/standards/ruff/ruff-complexity.toml`. Fix a `C901` finding by moving a
cohesive step into its own function or returning early; fix `PLR0913` by grouping
arguments that travel together into a typed dataclass or parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape).
Raising a limit or adding `# noqa` is not a fix.

`S603` is off in test files only, because tests run commands that they
choose themselves. Until consumers have removed their older `# noqa: S603`
comments, `external` stops `RUF100` from reporting unneeded ones in any file.
