# yamllint

YAML linting policy for [yamllint](https://yamllint.readthedocs.io/). The
exported payload is the root-canonical [`.yamllint.yaml`](../../.yamllint.yaml),
which `ci-workflows` reads from this repository at run time (it is not synced).

## Policy choices

- Extends yamllint's `default` ruleset with 2-space indentation
  (`indent-sequences: consistent`), trailing-space rejection, and final newline.
- `truthy`: allows `"true"`, `"false"`, `"on"`, `"off"` with `check-keys: false`
  so GitHub Actions `on:` triggers lint cleanly without quoting.
- `document-start` and `line-length` disabled to match [`.editorconfig`](../../.editorconfig).

## Defaults, extensions and overrides

`ci-workflows` passes `.yamllint.yaml` at run time when a consuming repository
has no `.yamllint` / `.yamllint.yaml` / `.yamllint.yml` of its own. A
repository-local yamllint config replaces this policy whole.

## Verification

`yamllint.test.sh` validates `.yamllint.yaml` structure unconditionally and
exercises `yamllint -c .yamllint.yaml` against `fixtures/good/valid.yaml` and
`fixtures/bad/invalid.yaml.txt` when `yamllint` is installed.
