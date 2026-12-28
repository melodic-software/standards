# Glossary policy

This zero-dependency Node checker enforces the mechanical rules of the [glossary standard](../../standards/engineering/glossaries.md). Reviewers decide which terms belong in a glossary.

## Usage

```sh
node components/glossary-policy/check-glossaries.mjs --repo .
```

Options:

- `--repo <dir>` (alias `--root <dir>`): repository root to scan (defaults to `.`).
- `--config <file>`: explicit JSON override file conforming to [`policy.schema.json`](policy.schema.json).
- `--ref <git-ref>`: check the tree of a ref, such as `origin/HEAD`, instead of the working tree. See [Checking a ref](#checking-a-ref).
- `--files-stdin`: read newline-delimited repo-relative paths from stdin and scope reported findings to changed glossaries, linked Markdown targets, or repo-wide config/map edits.
- `--json`: emit `{ ok, stats, findings }` JSON output.
- `--format text|json|preflight`: choose human-readable text, JSON summary, or [`preflight.provider.v1`](../preflight-providers/README.md) diagnostics JSON.

## Checking a ref

With `--ref`, the file list, glossaries, term uses, linked files and repository config come from the ref through [`git-tree-source.mjs`](lib/git-tree-source.mjs). To check the staged tree, pass `--ref "$(git write-tree)"`. The component defaults and an explicit `--config` file are still read from disk.

- The whole tree of the ref is checked, also when `--repo` is a subdirectory.
- Symlinks and submodules are skipped, so a link to one is reported as broken.
- A partial clone is not fetched. A missing blob fails the run and names the path and object ID. This relies on `GIT_NO_LAZY_FETCH`, which older Git releases ignore.

## Default-on rules

These rules are on by default. A repository can turn one off in `.github/glossary-policy.json`.

- `forbidAlsoCalledMarkers`: flags `Also called:` lines (rule `also-called-marker`).
- `forbidUnreferencedTerms`: flags terms with no use outside the glossaries and map (rule `unreferenced-term`).
- `requireReadmePointer`: with a root glossary or a glossary map, `README.md` must link one of them (rule `missing-readme-glossary-pointer`). A link in another file, such as `AGENTS.md`, does not count.

## Staging glossaries for review

[`stageGlossaries`](lib/stage-budget.mjs) picks the glossaries that fit the byte budgets for a set of changed files, and reports what it left out and why. It reads only through the port it is given. A canonical `GLOSSARY.md` is staged when a changed file sits in its directory; an `additionalGlossaryPaths` page only when it changed itself.

## Configuration cascade

[`loadConfig`](lib/config.mjs) applies these layers in order.

1. Component defaults in [`policy.json`](policy.json).
2. Optional `docs/conventions/domain-driven-design.yaml` (`glossary_file` and `glossary_map_file`).
3. Optional `.github/glossary-policy.json` (repo-local overrides matching [`policy.schema.json`](policy.schema.json)).
4. Explicit `--config <file>` CLI override.

## Byte budgets

Review tools can read `maxBytes`, `mapMaxBytes` and `maxTotalBytes` directly from [`policy.json`](policy.json) or call [`await loadDefaultPolicy()`](lib/config.mjs) for validated defaults. For a repository's effective settings, use [`checkRepository`](check-glossaries.mjs) and read the returned `config`.

See the [schema](policy.schema.json) for each budget's scope and the [boundary tests](byte-budgets.test.mjs) for examples.

## Checked rules

- [File discovery](lib/discovery.mjs), [map size and staged total](lib/validate.mjs)
- [Term format and individual glossary size](lib/parse-glossary.mjs)
- [Unreferenced terms](lib/term-usage.mjs) (`unreferenced-term`, enabled by default through `forbidUnreferencedTerms`). Each entry needs a use in a text file outside the glossaries and map. The check skips ignored directories and matches whole words case-insensitively, splitting `camelCase`, `PascalCase` and `snake_case`. A multiword term matches consecutive words in one file. For example, `nextBillingCycle` counts for “Billing cycle”. With `--files-stdin`, the checker searches the full tree for terms from in-scope glossaries.
- [Map coverage and shared terms](lib/validate-map.mjs)
- [Local links and anchors](lib/links.mjs)

## Admission evidence

- **Live consumer:** `melodic-software/standards` consumes this component via `.github/glossary-policy.json` (validating [`standards/process/automation-glossary.md`](../../standards/process/automation-glossary.md)), `npm run lint:glossary-policy`, `npm run test:glossary-policy` (wired into `check-policies` via `.github/capabilities/ci-tools/run-policies.ts`), and the `glossary-policy` provider entry in [`components/preflight-providers/manifest.json`](../preflight-providers/manifest.json).
- **Owner and outcome:** Owned by `melodic-software/standards`. Enforces every deterministic rule of [`standards/engineering/glossaries.md`](../../standards/engineering/glossaries.md) with actionable location and root-cause remediation messages while keeping semantic term selection out of static tooling. Rollback removes `components/glossary-policy/`, `.github/glossary-policy.json`, the `package.json` and `run-policies.ts` entries, and the `glossary-policy` entry in `components/preflight-providers/`.
- **Delivery boundary:** Zero-dependency Node ESM policy engine and JSON Schema owned in `melodic-software/standards`, exposed to local preflight through `components/preflight-providers/` so one implementation governs both CI and local developer/agent checks.
- **Alternatives and overlap:** Generic Markdown linters (`markdownlint-cli2`, `lychee`) check Markdown syntax and generic link reachability but do not enforce glossary naming, heading-only term definitions, duplicate terms, byte budgets, `GLOSSARY-MAP.md` coverage, or cross-context shared-term documentation under `## Relationships`.
- **Operational fit.** The [live repository test](check-glossaries.test.mjs) checks both glossaries for zero findings. The checker reads files in batches and stops looking for uses once it finds every term. It runs read-only on Node 24 without network access, elevated privileges or credentials. Policy violations exit `1` and invalid configuration or CLI arguments exit `2`.
- **Upstream health and legal/security fit:** First-party Node standard-library implementation (`node:child_process`, `node:fs`, `node:fs/promises`, `node:path`, `node:process`, `node:url`, `node:util`) under the repository license with zero third-party runtime dependencies and no network boundary.
- **Update path:** Maintained in-repo alongside `standards/engineering/glossaries.md`; no independent dependency root or lockfile.
- **Verification:** `check-glossaries.test.mjs` verifies valid fixtures (`fixtures/good/`), live `standards/process/automation-glossary.md`, every failure rule (`fixtures/bad/` and synthetic in-memory cases), config overrides and path-traversal rejection, `docs/conventions/domain-driven-design.yaml` cascade, `--files-stdin` scoping, and `preflight.provider.v1` JSON output.

## Enforcement rollout

**Blocking** in `melodic-software/standards` immediately upon admission: live observation against `melodic-software/standards` (`.github/glossary-policy.json` covering `standards/process/automation-glossary.md`) passes with 0 findings, so no separate advisory baseline period is required. Consumer repositories adopt via `gh-preflight` (`glossary-policy` provider) or CI invocation after confirming their existing glossaries pass.
