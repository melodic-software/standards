# ty Python Type Checker Policy

Canonical organization-wide configuration for Astral's [`ty`](https://docs.astral.sh/ty/)
Python type checker.

## Type checker choice

`ty` is the type checker for Python. No check runs Pyright. It stays installed on the computers of the
owner through `dotfiles`, to compare both or to switch back.

Ruff requires the annotations that `ty` needs (`ANN001`, `ANN002`, `ANN003` and `ANN2`), and
`missing-type-argument` asks for the content of a container, as in `list[str]`.

Two rules that ty leaves off by default also block here, because each finds a branch that can
never run or a case that nobody handled:

| Rule | Reports | Write instead |
| --- | --- | --- |
| `non-exhaustive-match` | a `match` that misses a possible value | the missing cases, or `case _:` |
| `redundant-condition-strict` | a condition that the types already decide, such as an `elif` for the last possible value | `else:`, or `else: assert_never(value)` when a new value must be handled |

When the second rule meets a constant that someone edits by hand, such as `DEBUGGING = 0`, read the
value at run time. An assignment inside a condition (`:=`) goes in its own statement.

## Consumption

CI (`ci-workflows` `check-static-analysis`) and local tooling layer this file as
the user-level base configuration (`$XDG_CONFIG_HOME/ty/ty.toml` on Unix,
`%APPDATA%\ty\ty.toml` on Windows) so repository-local `[tool.ty]` in
`pyproject.toml` or root `ty.toml` natively overrides individual rules without
duplicating the baseline.

The commit hook `standards-ty` checks the staged files. At a push, `gh preflight` checks all
changed Python files together, but only in a repository with ty settings of its own (`ty.toml`
or `[tool.ty]`), or with an `automation.json` whose `checks.languages`, if set, lists `python`.

## Python version

`ty.toml` sets no `python-version`. ty
[takes the lower bound](https://docs.astral.sh/ty/python-version/) of
`project.requires-python` in the root `pyproject.toml`, the field that also sets
[Ruff's target version](../ruff/README.md), so a repository declares its Python
floor once.
