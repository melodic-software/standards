# ty Python Type Checker Policy

Canonical organization-wide configuration for Astral's [`ty`](https://docs.astral.sh/ty/)
Python type checker.

## Type checker choice

`ty` is the default type checker for Python. Strict Pyright is an exception that
stays only in `dotfiles` and `claude-code-plugins`, which already run it. Do not
add Pyright to another repository.

## Consumption

CI (`ci-workflows` `check-static-analysis`) and local tooling layer this file as
the user-level base configuration (`$XDG_CONFIG_HOME/ty/ty.toml` on Unix,
`%APPDATA%\ty\ty.toml` on Windows) so repository-local `[tool.ty]` in
`pyproject.toml` or root `ty.toml` natively overrides individual rules without
duplicating the baseline.
