# Ruff

Strict linting and formatting policy for Python. The settings are in the
root [`ruff.toml`](../../ruff.toml); this component owns its documentation and
contract tests.

Ruff owns lint, formatting, imports, modernization, security heuristics, and
unused-symbol findings. [ty](../ty/README.md#type-checker-choice) states which
tool owns type correctness. The shared policy omits `target-version`, allowing
each repository's Python floor to drive syntax modernization. A consumer must
declare that floor in the root
`pyproject.toml` `project.requires-python` field; Ruff's
[version inference](https://docs.astral.sh/ruff/configuration/#inferring-the-python-version)
then selects the minimum supported version. Ruff infers nothing when a
configuration file is passed with `--config`, so in a repository without its own
Ruff configuration the shared git hooks, CI and [`ruff.sh`](ruff.sh), which the
[Python record](../../docs/conventions/ecosystems/python.org.yaml) runs, read the
field and pass `--target-version`. Without that declaration, Ruff's documented fallback applies
instead of repository policy.

A repository without its own Ruff configuration needs no copy: the git hooks, CI
and `gh preflight` read this file. For VS Code, `dotfiles` sets
[`ruff.configuration`](https://docs.astral.sh/ruff/editors/settings/#configuration)
to this file in the clone of standards, with `filesystemFirst`, so that a
repository's own configuration comes first.

In a repository with its own root configuration, a nested Python project may use
Ruff's native `extend` plus `extend-select` and
`extend-per-file-ignores` for additive policy. Without one, the git hooks, CI and
`gh preflight` pass this file with `--config`, so Ruff ignores a nested
configuration. No repository receives a copy at the moment. The first one that needs root
settings of its own first adds `.ruff-standards.toml` to
[`copied-files.mjs`](../../distribution/copied-files.mjs) with a change of
[ADR 0012](../../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md).
Then it adds a component for `ruff.toml` with that destination to the
[sync manifest](../../distribution/sync-manifest.yml), and extends the copy from its own
`ruff.toml`:

```toml
extend = ".ruff-standards.toml"
target-version = "py313"

[lint]
extend-select = ["PT"]
```

That `ruff.toml` holds only `target-version`, more rules in `extend-select`, and
excludes. The shared file must sit at the repository root: Ruff resolves a
`per-file-ignores` pattern against the folder of the file that declares it, so
from a subfolder `**/tests/**` does not match the repository's tests.

`skip-magic-trailing-comma` is on, so code has one layout, however it was laid out before:
a trailing comma does not keep a list split that fits on a line. Ruff then warns unless
`split-on-trailing-comma` is off, which does the same for imports. `line-length` is
Ruff's default, so a Ruff run without this file breaks lines at the same width.

`fixtures/` and `ruff.test.sh` prove lint, format, banned-API, and timezone-aware
datetime rules. Fixtures and tests stay in this source slice and are not
distributed.

`ruff.toml` sets the argument-count (`PLR0913`),
boolean-expression (`PLR0916`, max 3), and magic-value (`PLR2004`, exempting
`tests/**`, `test_*.py`, `*_test.py`, `constants.py`, and `constants/**`)
thresholds, without selecting those three rules in the base file so a plain
`ruff check` does not break legacy baselines. The shared static-analysis check
in `ci-workflows` reads [`ruff-complexity.toml`](ruff-complexity.toml) (which
selects `PLR0913` only so existing consumer numeric ceilings stay
stable), and `standards-lint-python` selects `PLR0913`.
Ruff has no rule for cognitive complexity;
[complexipy](../complexipy/complexipy.toml) limits it instead of `C901`.
A repository that wants the other two adds
`"PLR0916", "PLR2004"` to `extend-select` under `[lint]` in its root `ruff.toml`,
in the same list as its other codes. An `extend-select` outside `[lint]` is
deprecated, and Ruff ignores it when `[lint]` has one too. The limits of these two
rules are our own judgment, and stricter than Ruff's defaults:
[`max-bool-expr`](https://docs.astral.sh/ruff/settings/#lint_pylint_max-bool-expr)
is 5 there, and
[`allow-magic-value-types`](https://docs.astral.sh/ruff/settings/#lint_pylint_allow-magic-value-types)
skips strings and bytes. With our empty list, `PLR2004` gave 6,357 findings in
1,402 Python files of 9 repositories on 2026-12-24; with Ruff's default, 790.

Python repositories using pytest should
additionally add `"PT"` to that same `[lint]` list
(repositories using stdlib `unittest` omit `PT`).

Fix a `PLR0916`
finding by moving a cohesive step or predicate into its own named function or
returning early; fix `PLR0913` by grouping arguments that travel together into
a typed dataclass or parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape);
fix `PLR2004` by naming the domain threshold constant. Raising a limit or adding
`# noqa` is not a fix.

`ruff.toml` does select the branch (`PLR0912`) and nesting (`PLR1702`) limits.
Both are the highest value that any repository had when they were added
(2026-12-23), not Ruff's lower defaults, so no code needed a suppression. Fix
`PLR0912` by moving a group of branches into its own function or by a lookup
table, and `PLR1702` by returning early or moving the inner block out. The
statement limit (`PLR0915`) stays off: on that date 27 functions were over Ruff's
default of 50, the longest with 163 statements.

The `ANN` codes require a type for each parameter and return value. `ANN401`, which bans `Any`, is
off. `ruff check --fix --unsafe-fixes` can add return types that follow from the code; it cannot add
the type of a parameter.

The `FIX` rules block a comment that starts with `TODO`, `FIXME`, `HACK` or `XXX`, with
or without an issue: by the [comment rule](../../standards/engineering/code-comments.md),
open work lives in an issue or a pull request.

`S603` is off in test files only, because tests run commands that they
choose themselves. `RUF100` reports a `# noqa: S603` that a test file no longer
needs: remove the comment.

Code that no other file uses is left to review on purpose. Ruff sees one file at a
time, and no tool that finds the rest is chosen. `vulture` 2.16 gave 90 findings in the
repositories on 2026-12-29, 19 of them outside tests.
At most 2 of 30 that were checked by hand were real: the others are called by name or by
a framework, a limit that the
[vulture README](https://github.com/jendrikseipp/vulture#readme) names itself.
