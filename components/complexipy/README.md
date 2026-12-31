# complexipy

Limit for the [cognitive complexity](https://www.sonarsource.com/resources/cognitive-complexity/) of Python functions, checked by [complexipy](https://github.com/rohaquinlop/complexipy).

## Defaults, extensions and overrides

[`complexipy.toml`](complexipy.toml) is the only place of the limit. Its value is the one that [Biome](../biome/README.md) uses for TypeScript. The `standards-complexipy` commit hook and the `check-static-analysis` action in `ci-workflows` always read this file. A complexipy setting in the checked repository has no effect.

A repository leaves files out under `checks.staticAnalysis.tools.complexipy.exclude` in `automation.json`, with a reason. The [suppression check](../policy-ratchets/README.md) wants a category and a reason for each `# complexipy: ignore`.

## Updates

`ci-workflows` pins the version. A new version can score the same function differently, so count the findings of all repositories before an update.

## Verification

`complexipy.test.sh` runs the commit hook with the real tool. It skips without `complexipy` or `node` on `PATH`; in CI a skip fails the run.
