# Biome policy

Shared Biome linting, formatting, and import-organization policy. The sync
delivers `biome.json` and `biome-complexity.json` to each target under
`.github/standards/biome/` (the `biome` component in
`distribution/sync-manifest.yml`).

The ruleset is strict and marked `root: false` so a target can extend it from
its own root config by relative path while retaining repository-specific scope:

```json
{
  "root": true,
  "extends": ["./.github/standards/biome/biome.json"],
  "files": { "includes": ["src/**", "tests/**"] }
}
```

Biome owns lint, format, and import sorting; TypeScript owns type correctness.
Project scope belongs in the target's root config and is intentionally absent
from the shared file. The ruleset needs Biome 2.6.11 or later within major
version 2. `fixtures/` and `biome.test.sh` prove named non-default rules fire
through a relative-path extends.

`noUnnecessaryConditions` is left off on purpose. Of its 405 findings in
automation-console and ci-workflows (Biome 2.6.11), only 15 proved real. The others
flag fallbacks that the code needs: on index access, which
`noUncheckedIndexedAccess` requires, on data cast from an outside source, and on
variables that a callback changes. A repository may turn it on in its own file.

`noConsole` allows `console.error` and `console.warn`, which write to standard
error in Node.js, and blocks the methods that write to standard output, such as
`console.log` and `console.info`. A program writes its result with
`process.stdout.write`. Code that runs in a browser, and an MCP server that bans
`console` altogether, puts the strict form in its own root config. The empty list
is required, because a plain `"error"` keeps the shared list:

```json
{
  "overrides": [
    {
      "includes": ["src/client/**"],
      "linter": {
        "rules": {
          "suspicious": {
            "noConsole": { "level": "error", "options": { "allow": [] } }
          }
        }
      }
    }
  ]
}
```

The commit hooks ([`components/lefthook`](../lefthook/README.md)) and CI
(`check-static-analysis` in ci-workflows) need no `extends`: they load
`biome.json`, then the repository's own `biome.json` or `biome.jsonc`, then
`biome-complexity.json`. The later file wins, so the repository's own file needs
only its scope and the rules it changes. An editor or a direct `biome` run reads
only that file and what it extends. For the hooks, `automation.json` decides the
rest:

| `automation.json` | Hooks |
| --- | --- |
| Biome mode `enforcing` or `auto`, or no mode | the three layers |
| `checks.runChecks.biome` is `false`, or there is no `automation.json` | only the repository's own file; skipped without one |
| Biome mode `advisory` or `off`, or `enabled` is `false` | skipped |

The Biome mode is `checks.staticAnalysis.tools.biome.mode`, otherwise
`checks.staticAnalysis.mode`.

For new packages and diff-ratcheted modules that enforce function complexity and
parameter arity (`noExcessiveCognitiveComplexity` max 15, `useMaxParams` max 5)
without breaking legacy baselines on existing synced consumers, layer
`biome-complexity.json` after `biome.json` in `extends`:

```json
{
  "root": true,
  "extends": [
    "./.github/standards/biome/biome.json",
    "./.github/standards/biome/biome-complexity.json"
  ]
}
```

For greenfield packages opting into stricter style and performance rules
(`style/useBlockStatements`, `style/noParameterAssign`, `style/noMagicNumbers`
with test/constants/fixture overrides, and `performance/noAwaitInLoops`; deep
parent traversals are enforced cross-language by
[`components/policy-ratchets/`](../policy-ratchets/README.md)
`no-deep-parent-traversal`), [`biome-strict.json`](biome-strict.json) is an
opt-in reference preset in this repository (it is not synced by
`distribution/sync-manifest.yml` by default, and stays separate from
`biome-complexity.json` so live-fetched CI complexity ceilings on existing
consumers stay unaffected). Consumers opt in directly in their root
`biome.json` / `biome.jsonc`:

```json
{
  "linter": {
    "rules": {
      "performance": { "noAwaitInLoops": "error" },
      "style": {
        "noMagicNumbers": "error",
        "noParameterAssign": "error",
        "useBlockStatements": "error"
      }
    }
  }
}
```

Fix `noExcessiveCognitiveComplexity` by extracting cohesive helper functions and
early returns; fix `useMaxParams` by grouping co-traveling arguments into a
named parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape)
rather than adding inline suppressions.
