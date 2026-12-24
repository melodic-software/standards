# shellcheck shell=sh

repository_configures_ruff() {
  [ -f ruff.toml ] || [ -f .ruff.toml ] ||
    { [ -f pyproject.toml ] && grep -qE '^\[tool\.ruff(\]|\.)' pyproject.toml; }
}

requires_python_target_version() {
  [ -f pyproject.toml ] || return 0
  ruff check --show-settings pyproject.toml |
    sed -nE 's/^linter\.unresolved_target_version = 3\.([0-9]+)$/py3\1/p'
}

shared_ruff_config() {
  repository_configures_ruff || printf '%s\n' "$1/ruff.toml"
}
