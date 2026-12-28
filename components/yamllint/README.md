# yamllint

YAML linting policy for [yamllint](https://yamllint.readthedocs.io/). The
exported payload is the root-canonical [`.yamllint.yaml`](../../.yamllint.yaml),
which `ci-workflows` reads from this repository at run time (it is not synced).

## Policy choices

- Extends yamllint's `default` ruleset with trailing-space rejection and final newline.
- `indentation` disabled: Biome formats YAML, and yamllint refuses the way Biome indents a
  multi-line `{ }` map inside a list. Indentation that breaks the syntax still fails.
- `truthy`: allows `"true"`, `"false"`, `"on"`, `"off"` with `check-keys: false`
  so GitHub Actions `on:` triggers lint cleanly without quoting.
- `document-start` and `line-length` disabled to match [`.editorconfig`](../../.editorconfig).

## Defaults, extensions and overrides

The `check-static-analysis` action in `ci-workflows` and the `standards-yamllint`
commit hook always read this `.yamllint.yaml`. A yamllint config in the checked
repository has no effect.

## Verification

`yamllint.test.sh` runs `yamllint -c .yamllint.yaml` on `fixtures/good/valid.yaml`
and `fixtures/bad/invalid.yaml.txt`. It needs `yamllint` on `PATH` and skips
without it. In CI a skip fails the run; the `Check Core Languages` job uses the
`yamllint` of its runner image.
