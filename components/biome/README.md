# Biome policy

Shared Biome linting, formatting, and import-organization policy.

The commit hooks, `gh preflight check`, and CI read the files here, so no repository
keeps a copy of them or names them in `extends`. The `biome.json` or `biome.jsonc` of a
repository holds only its scope and the rules it changes:

```json
{
  "root": true,
  "files": { "includes": ["**", "!src/generated.js"] }
}
```

`files.includes` starts with `**` and then names what stays unchecked, each with its
reason. A list of what to check, such as `["src/**", "tests/**"]`, would leave a new
file in any other folder unchecked without a message, so `biome-layers.mjs` refuses it,
also in a file that the repository file extends. Leave `files` out to check everything
that Git does not ignore. An override may name its files.

Third-party files belong in a `vendor/` folder. `biome-layers.mjs` leaves out every
folder of that name, so no repository needs an entry for it.

Biome owns lint, format, and import sorting; TypeScript owns type correctness.
For YAML it owns only the format, and yamllint stays the linter. Write a mapping in
braces only where it fits on one line. Biome indents a longer one deeper than the
`indentation` rule of yamllint allows, so write that one as a block.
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

Calls of functions and options that a library marks `@deprecated` are left to review on
purpose. Biome's `noDeprecatedImports` covers only what is imported. The rule
[`no-deprecated`](https://typescript-eslint.io/rules/no-deprecated/) covers the rest, but
in a trial on 2026-12-29 only 3 of its 13 findings outside tests were real
(`claude-code-plugins` and `game-studio` not counted). It would also need ESLint and
[TypeScript 6 beside version 7](https://typescript-eslint.io/users/dependency-versions/#typescript-7).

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

`noRestrictedGlobals` refuses a name such as `print`, `name` or `event` that the file
neither declares nor imports. Such a name is also a browser global, so TypeScript and
`noUndeclaredVariables` take it for the browser's own. The list is
[`confusing-browser-globals`](https://www.npmjs.com/package/confusing-browser-globals)
1.0.11 without the names that browser code here uses correctly on their own, such as
`location`, `innerWidth` and `addEventListener`: the whole list gave 585 findings, and
none was a mistake (Biome 2.6.12). `window.print` stays allowed.

The commit hooks ([`components/lefthook`](../lefthook/README.md)) and CI
(`check-static-analysis` in ci-workflows) need no `extends`: they load
`biome.json`, then the repository's own `biome.json` or `biome.jsonc`, then
`biome-complexity.json`. The later file wins, so the repository's own file needs
only its scope and the rules it changes. The hooks, `biome.sh`,
`gh preflight check` and CI all build these layers with
[`biome-layers.mjs`](../lefthook/lib/biome-layers.mjs). An editor or a direct `biome` run reads
only that file and what it extends. For the hooks, `automation.json`, or
`.github/automation.json` without one in the root, decides the rest. They read it
as staged and as committed in `HEAD`, and the stricter one applies:

| `automation.json` | Hooks |
| --- | --- |
| Biome mode `enforcing` or `auto` | the three layers |
| `checks.runChecks.biome` is `false` or has `enabled: false`, or there is no `automation.json` | only the repository's own file; skipped without one |
| Biome mode `advisory`, or `checks.staticAnalysis.tools.biome.enabled` is `false` while `checks.runChecks.biome` is not set | skipped |

The hooks, `biome.sh`, `gh preflight check` and CI also leave out the files under
`checks.staticAnalysis.tools.biome.exclude`. An editor or a direct `biome` run does not
read that list, so a file that no tool may rewrite belongs in `files.includes`.

The Biome mode is `checks.runChecks.biomeMode`, otherwise
`checks.staticAnalysis.tools.biome.mode`, otherwise
`checks.staticAnalysis.mode`, otherwise the default in
[`check-defaults.json`](../check-defaults/check-defaults.json).

To run Biome by hand as the table says, with the same three layers, start
[`biome.sh`](biome.sh) from the repository root with a Biome command and its
arguments, such as `check -- src/example.ts`. It reads `automation.json` from the
working tree. When `package.json` pins `@biomejs/biome`, it refuses to run another
version.

A repository that pins Biome in `package.json` starts it with these npm scripts and no
script file of its own:

```json
{
  "scripts": {
    "biome": "biome --version >&2 && git -c \"alias.biome=!sh \\\"${STANDARDS_DIR:-$(git rev-parse --git-path info/lefthook-remotes/standards-main)}/components/biome/biome.sh\\\"\" biome",
    "lint": "node --run biome -- check",
    "lint:fix": "node --run biome -- check --write"
  }
}
```

- The rules come from `STANDARDS_DIR`, which a CI job sets, else from the checkout of the
  commit hooks. "cannot open" or "No such file" for `biome.sh` means that this checkout is
  missing: run `lefthook install`.
- Git runs the [alias](https://git-scm.com/docs/git-config#Documentation/git-config.txt-alias)
  in its own `sh`, so the line also works on Windows, where npm uses `cmd.exe` and `sh`
  is often not on `PATH`.
- `biome --version` prints the version that runs, and shows Knip that `@biomejs/biome` is
  used. If it is not found, run `npm ci --ignore-scripts`.

`biome-complexity.json` limits function complexity (`noExcessiveCognitiveComplexity`,
at most 15) and parameters (`useMaxParams`, at most 5).

Fix `noExcessiveCognitiveComplexity` by extracting cohesive helper functions and
early returns; fix `useMaxParams` by grouping co-traveling arguments into a
named parameter object per
[`standards/review/code-quality.md`](../../standards/review/code-quality.md#parameter-and-model-shape)
rather than adding inline suppressions.

## Import boundaries

A repository that has layers states them in its own `biome.json` with
[`noRestrictedImports`](https://biomejs.dev/linter/rules/no-restricted-imports/). The
hooks, `gh preflight check` and CI read them from there, so no repository needs an own
test that parses imports:

```json
{
  "overrides": [
    {
      "includes": ["src/core/**", "!**/*.test.ts"],
      "linter": {
        "rules": {
          "style": {
            "noRestrictedImports": {
              "level": "error",
              "options": {
                "patterns": [
                  {
                    "group": ["node:*", "node:*/**", "**/adapters/**", "!**/adapters/index.ts"],
                    "message": "Core reads and writes nothing. Take the value as a parameter."
                  }
                ]
              }
            }
          }
        }
      }
    }
  ]
}
```

- **Patterns match the text of the import,** not the file that it leads to. Name the folder,
  as in `**/adapters/**`, so that the depth of the importing file does not matter. `*` stops at
  a slash, so `node:*` alone misses `node:fs/promises`. `!` lets a public file through.
- **Overrides do not add up.** When two of them fit a file, the rule of the last one counts
  alone, so it must repeat what still applies.
- **It checks only the import itself,** not what that file imports in turn. A rule about
  everything that a file reaches needs
  [dependency-cruiser](https://github.com/sverweij/dependency-cruiser).
- **Other languages:** in C# a project reference is the strongest boundary, and
  [ArchUnitNET](https://github.com/TNG/ArchUnitNET) checks namespaces within a project. In Go
  it is an `internal/` folder, then `depguard`.
