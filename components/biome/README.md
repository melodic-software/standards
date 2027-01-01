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
For YAML it owns only the format, and yamllint stays the linter.
Project scope belongs in the target's root config and is intentionally absent
from the shared file: Biome joins the lists of both files, so an entry there would
widen or replace the scope of a target. For `packages.lock.json` the shared file
only turns the formatter off, because
[NuGet restore](https://learn.microsoft.com/nuget/consume-packages/package-references-in-project-files#locking-dependencies)
writes it in its own layout. The ruleset needs Biome 2.6.11 or later within major
version 2. `fixtures/` and `biome.test.sh` prove named non-default rules fire
through a relative-path extends.

`javascript.formatter.expand` is `never`, so code has one layout, however it was laid out
before: an object that fits on a line goes on one line. With Biome's default, `auto`, a
line break after `{` keeps the object split, so one run with a shorter `lineWidth`, such
as a direct `biome` run, would leave its line breaks behind. JSON keeps `auto`, because
npm writes `package.json` with one entry per line.

`noUnnecessaryConditions` is left off on purpose. Of its 405 findings in
automation-console and ci-workflows (Biome 2.6.11), only 15 proved real. The others
flag fallbacks that the code needs: on index access, which
`noUncheckedIndexedAccess` requires, on data cast from an outside source, and on
variables that a callback changes. A repository may turn it on in its own file.

Calls of functions and options that a library marks `@deprecated` are left to review on
purpose, and Biome's `noDeprecatedImports` is off. It covers only what is imported. The rule
[`no-deprecated`](https://typescript-eslint.io/rules/no-deprecated/) covers the rest, but
in a trial on 2026-12-29 only 3 of its 13 findings outside tests were real
(`game-studio` not counted). It would also need ESLint and
[TypeScript 6 beside version 7](https://typescript-eslint.io/users/dependency-versions/#typescript-7).

Type casts and state at module level are left to review on purpose. A check here needs
at least 9 useful findings in 10, the
[limit that Google sets for a new check](https://abseil.io/resources/swe-book/html/ch20.html).
In a trial on 2026-12-30 one agent judged random samples of the findings outside tests,
and nobody repeated its judgment:

| Left to review | Findings | Real | Why, and when to try again |
|---|---|---|---|
| `value as T` | 1,892 | 2 of 30 | Most casts state what TypeScript cannot express. Biome's [`noUnsafeTypeAssertion`](https://biomejs.dev/linter/rules/no-unsafe-type-assertion/) refuses all of them, and the more exact rule of typescript-eslint does not run on TypeScript 7. Try again when Biome has an exact rule or typescript-eslint supports version 7. |
| `value as unknown as T` | 78 | 5 of 30 | The same reason and the same event. |
| Outside data cast to a type, as in `JSON.parse(text) as T` | 85 | 10 of 30 | Most code checks the data right after the cast. Counting only casts that are returned at once and casts of network answers gave 13 of 20. Try again when a rule sees whether a check follows. |
| `let` or a collection at module level | 281 | about 2 of 30 | Most are caches, the state of one browser page or start scripts. Try again when such state causes a fault that a rule with 9 useful findings in 10 would have caught. |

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
`noUndeclaredVariables` (enabled with `checkTypes: false`) take it for the browser's own. The list is
[`confusing-browser-globals`](https://www.npmjs.com/package/confusing-browser-globals)
1.0.11 without the names that browser code here uses correctly on their own, such as
`location`, `innerWidth` and `addEventListener`: the whole list gave 585 findings, and
none was a mistake (Biome 2.6.12). `window.print` stays allowed.

`noFocusedTests` is scoped through `overrides` to `**/*.test.*` and `**/*.spec.*` so
non-test helpers such as `fit(...)` are not falsely flagged. `noGlobalDirnameFilename`
is scoped through `overrides` to `**/*.mjs`, `**/*.mts`, `**/*.ts`, and `**/*.tsx` so
valid CommonJS `.cjs` and `.js` files are not broken while ESM and TypeScript enforce
`import.meta.dirname` and `import.meta.filename`. Because Biome evaluates `overrides`
after top-level rules, a repository that needs to adjust either rule must do so inside
a matching `overrides` entry rather than at the top level of its `biome.json`.
`javascript.globals` declares Node 24 explicit resource management globals
(`AsyncDisposableStack`, `DisposableStack`, and `SuppressedError`) for
`noUndeclaredVariables`. `noEvolvingTypes` requires explicit type annotations on empty
arrays and uninitialized `let` bindings so their types do not silently evolve.

The commit hooks ([`components/lefthook`](../lefthook/README.md)) and CI
(`check-static-analysis` in ci-workflows) need no `extends`: they load
`biome.json`, then the repository's own `biome.json` or `biome.jsonc`, then
`biome-complexity.json`. The later file wins, so the repository's own file needs
only its scope and the rules it changes. A repository with more than one
Biome file in its root is refused, because Biome reads only the first. Without Node, the
commit hooks cannot see that. The hooks, `biome.sh`,
`gh preflight check` and CI all build these layers with
[`biome-layers.mjs`](../lefthook/lib/biome-layers.mjs). An editor or a direct `biome` run reads
only that file and what it extends. For the hooks, `automation.json`, or
`.github/automation.json` without one in the root, decides the rest. They read it
as staged and as committed in `HEAD`, and the stricter one applies:

| `automation.json` | Hooks |
| --- | --- |
| Biome mode `enforcing` or `auto` | the three layers, at a commit without the [rules that read other files](#rules-that-read-other-files) |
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

## Rules that read other files

The rules of Biome's `project` and `types`
[domains](https://biomejs.dev/linter/domains/) follow imports or need types, for example
`noImportCycles` and `noFloatingPromises`. One of them is enough to make Biome read the
whole repository: one file then takes 2 to 3 seconds of processor time instead of 0.04.

So `standards-lint-js` leaves out every rule of both domains at a commit, also one that
the repository itself turns on, together with the report of an unused `biome-ignore`. They
stay on in the push check, `biome.sh`, `gh preflight check` and CI.

`CROSS_FILE_RULES` in [`biome-layers.mjs`](../lefthook/lib/biome-layers.mjs) lists those
that the shared files turn on, because Biome reads the repository for them even when a
command skips them. A test fails when one is missing there. A repository that turns on
another one gets slower commits until the list names it.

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
                    "group": ["node:*", "node:*/**", "**/adapters/**"],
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
  a slash, so `node:*` alone misses `node:fs/promises`. `!` lets a public file through, for
  example `"../*/**", "!../*/index.ts"` between the slices of one folder.
- **Overrides do not add up.** When two of them fit a file, the rule of the last one counts
  alone, so it must repeat what still applies.
- **It checks only the import itself,** not what that file imports in turn. A rule about
  everything that a file reaches needs
  [dependency-cruiser](https://github.com/sverweij/dependency-cruiser).
- **Other languages:** see [C#](../dotnet-analysis/README.md#vertical-slice-architecture-tests-and-test-naming)
  and [Go](../go-analysis/README.md).
