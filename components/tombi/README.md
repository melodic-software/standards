# Tombi Offline Schemas

Shared [Tombi](https://tombi-toml.github.io/tombi/) configuration ([`tombi.toml`](tombi.toml))
and vendored JSON Schema 2020-12 definitions under [`schemas/`](schemas/) for
offline TOML schema validation (`tombi lint --offline --no-cache`).

`tombi` already embeds schemas for `pyproject.toml`, `Cargo.toml`, and
`tombi.toml`. This component extends offline schema validation to organization
tool configs so wrong value types, invalid enums, and unknown Ruff keys fail in
`pre-commit` without network access:

- [`schemas/typos.schema.json`](schemas/typos.schema.json) (`_typos.toml`, `typos.toml`, `.typos.toml`)
- [`schemas/ruff.schema.json`](schemas/ruff.schema.json) (`ruff.toml`, `.ruff.toml`, `ruff-*.toml`)
- [`schemas/ty.schema.json`](schemas/ty.schema.json) (`ty.toml`)
- [`schemas/lychee.schema.json`](schemas/lychee.schema.json) (`lychee.toml`, `.lychee.toml`)
- [`schemas/stylua.schema.json`](schemas/stylua.schema.json) (`stylua.toml`, `.stylua.toml`)
- [`schemas/selene.schema.json`](schemas/selene.schema.json) (`selene.toml`)
- [`schemas/gitleaks.schema.json`](schemas/gitleaks.schema.json) (`.gitleaks.toml`, `gitleaks*.toml`)

## How the hook loads it

`.lefthook/pre-commit/standards-lint-toml.sh` isolates user config in a scratch
`XDG_CONFIG_HOME` directory and copies [`tombi.toml`](tombi.toml) and
[`schemas/`](schemas/) into `$XDG_CONFIG_HOME/tombi/`. A repository without its
own `tombi.toml` automatically gets offline schema validation; a repository
that commits its own `tombi.toml` keeps precedence over the XDG fallback.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`standards-lint-toml` hook and `components/tombi/tombi-schemas.test.mjs`) and every repository using the shared Lefthook pipeline.
- **Owner and outcome:** Owned by `melodic-software/standards`. Catches invalid option types, bad enum values, and unknown Ruff keys in TOML tool configurations offline in ~10–50 ms with zero new binaries. Rollback removes `components/tombi/` and the XDG copy in `standards-lint-toml.sh`.
- **Delivery boundary:** Config and schemas live in `standards`; tool version pin lives in `ci-workflows`.
- **Alternatives and overlap:** `tombi` is already installed and runs on every staged `.toml` file; adding `taplo` or invoking `check-jsonschema` in pre-commit would duplicate work or add ~500 ms per commit.
- **Operational fit:** Pure static JSON Schema 2020-12 files; `--offline --no-cache` deterministic; zero network calls.
- **Upstream health & legal/security fit:** Standard JSON Schema Draft 2020-12 consumed by `tombi` (`>=1.12.x`).
- **Update path:** Updated alongside tool version bumps when new upstream options are adopted.
- **Verification:** `components/tombi/tombi-schemas.test.mjs` validates every schema with Ajv Draft 2020-12, lints `tombi.toml` and all repository configs, and proves invalid option types and values fail offline for all 7 schemas.
