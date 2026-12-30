# ty Python Type Checker Policy

Canonical organization-wide configuration for Astral's [`ty`](https://docs.astral.sh/ty/)
Python type checker.

## Type checker choice

`ty` is the default type checker for Python. Only `claude-code-plugins` still runs
strict Pyright, which it had before this choice. Do not add Pyright to another
repository.

A repository that wants more adds `missing-type-argument`, `non-exhaustive-match` and
`redundant-condition-strict` in its own `ty.toml`, and requires annotations with the
Ruff codes `ANN001`, `ANN002`, `ANN003` and `ANN2` ([how to extend](../ruff/README.md)).
`dotfiles` does both.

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
