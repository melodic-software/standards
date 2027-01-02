# yamllint

YAML linting policy for [yamllint](https://yamllint.readthedocs.io/). The
exported payload is the root-canonical [`.yamllint.yaml`](../../.yamllint.yaml),
which `ci-workflows` reads from this repository at run time (it is not synced).

## Policy choices

- Only rules about content are on: `anchors`, `comments`, `key-duplicates` and `truthy`.
  [Biome](../biome/README.md) formats YAML in every repository, so the config does not extend
  yamllint's `default` ruleset, whose other rules check the layout a second time.
- `anchors`: also refuses an anchor that no alias uses.
- `truthy`: allows `"true"`, `"false"`, `"on"`, `"off"` with `check-keys: false`
  so GitHub Actions `on:` triggers lint cleanly without quoting.

## Defaults, extensions and overrides

The `check-static-analysis` action in `ci-workflows` and the `standards-yamllint`
commit hook always read this `.yamllint.yaml`. A yamllint config in the checked
repository has no effect.

## Verification

`yamllint.test.sh` runs `yamllint -c .yamllint.yaml` on `fixtures/good/valid.yaml`
and `fixtures/bad/invalid.yaml.txt`. It needs `yamllint` on `PATH` and skips
without it. In CI a skip fails the run; the `Check Core Languages` job uses the
`yamllint` of its runner image.
