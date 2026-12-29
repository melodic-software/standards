# Biome policy

Shared Biome linting, formatting, and import-organization policy.

The commit hooks, the push check and CI read the files here, so a repository needs
no copy of them. Only a repository that starts `biome` itself, for example from
`package.json`, gets `biome.json` and `biome-complexity.json` under
`.github/standards/biome/` from the sync (the `biome` component in
`distribution/sync-manifest.yml`).

The ruleset is strict and marked `root: false` so such a target can extend it from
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
from the shared file: Biome joins the lists of both files, so an entry there would
widen or replace the scope of a target. For `packages.lock.json` the shared file
only turns the formatter off, because
[NuGet restore](https://learn.microsoft.com/nuget/consume-packages/package-references-in-project-files#locking-dependencies)
writes it in its own layout. The ruleset needs Biome 2.6.11 or later within major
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
only that file and what it extends. For the hooks, `automation.json`, or
`.github/automation.json` without one in the root, decides the rest. They read it
as staged and as committed in `HEAD`, and the stricter one applies:

| `automation.json` | Hooks |
| --- | --- |
| Biome mode `enforcing` or `auto` | the three layers |
| `checks.runChecks.biome` is `false` or has `enabled: false`, or there is no `automation.json` | only the repository's own file; skipped without one |
| Biome mode `advisory`, or `checks.staticAnalysis.tools.biome.enabled` is `false` while `checks.runChecks.biome` is not set | skipped |

The Biome mode is `checks.runChecks.biomeMode`, otherwise
`checks.staticAnalysis.tools.biome.mode`, otherwise
`checks.staticAnalysis.mode`, otherwise the default in
[`check-defaults.json`](../check-defaults/check-defaults.json).

To run Biome by hand as the table says, with the same three layers, start
[`biome.sh`](biome.sh) from the repository root with a Biome command and its
arguments, such as `check -- src/example.ts`. It reads `automation.json` from the
working tree.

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

Fix `noExcessiveCognitiveComplexity` by extracting cohesive helper functions and
early returns; fix `useMaxParams` by grouping co-traveling arguments into a
named parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape)
rather than adding inline suppressions.
