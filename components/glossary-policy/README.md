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
- `--files-stdin`: read newline-delimited repo-relative paths from stdin and scope reported findings to changed glossaries or repo-wide config/map edits.
- `--json`: emit `{ ok, stats, findings }` JSON output.
- `--format text|json|preflight`: choose human-readable text, JSON summary, or [`preflight.provider.v1`](../preflight-providers/README.md) diagnostics JSON.

## Checking a ref

With `--ref`, the file list, glossaries, term uses and repository config come from the ref through [`git-tree-source.mjs`](lib/git-tree-source.mjs). To check the staged tree, pass `--ref "$(git write-tree)"`. The component defaults and an explicit `--config` file are still read from disk.

- The whole tree of the ref is checked, also when `--repo` is a subdirectory.
- Symlinks and submodules are skipped.
- A partial clone is not fetched. A missing blob fails the run and names the path and object ID. This relies on `GIT_NO_LAZY_FETCH`, which older Git releases ignore.

## Checked rules

Configuration layers resolve in order: [`policy.json`](policy.json) (schema: [`policy.schema.json`](policy.schema.json)), optional `docs/conventions/domain-driven-design.yaml` (`glossary_file`, `glossary_map_file`), optional `.github/glossary-policy.json`, and explicit `--config`.

- `forbidUnreferencedTerms` (`unreferenced-term`, on by default): requires every term to appear outside the glossaries and map, matching whole words case-insensitively and splitting `camelCase`, `PascalCase`, and `snake_case` (multiword terms match consecutive words within a prose/identifier segment—preserving Markdown and code-comment soft wraps and verbatim punctuated terms—without joining identifiers across code syntax boundaries such as `play(session)`; `--files-stdin` searches the full tree for terms from in-scope glossaries).
- `requireReadmePointer`: requires `README.md` (not `AGENTS.md`) to link the root glossary or glossary map when present.
- `forbidAlsoCalledMarkers`, file discovery, heading-only term format, and `GLOSSARY-MAP.md` coverage live under `lib/`.

[Lychee](../lychee/README.md) checks the links and anchors of these files, as of every other Markdown file.

## Admission evidence

- **Live consumer:** `melodic-software/standards` consumes this component via `.github/glossary-policy.json` (validating [`standards/process/automation-glossary.md`](../../standards/process/automation-glossary.md)), `npm run lint:glossary-policy`, `npm run test:glossary-policy` (wired into `check-policies` via `.github/capabilities/ci-tools/run-policies.ts`), and the `glossary-policy` provider entry in [`components/preflight-providers/manifest.json`](../preflight-providers/manifest.json).
- **Owner and outcome:** Owned by `melodic-software/standards`. Enforces every deterministic rule of [`standards/engineering/glossaries.md`](../../standards/engineering/glossaries.md) with actionable location and root-cause remediation messages while keeping semantic term selection out of static tooling. Rollback removes `components/glossary-policy/`, `.github/glossary-policy.json`, the `package.json` and `run-policies.ts` entries, and the `glossary-policy` entry in `components/preflight-providers/`.
- **Delivery boundary:** Zero-dependency Node ESM policy engine and JSON Schema owned in `melodic-software/standards`, exposed to local preflight through `components/preflight-providers/` so one implementation governs both CI and local developer/agent checks.
- **Alternatives and overlap:** Generic Markdown linters (`markdownlint-cli2`, `lychee`) check Markdown syntax and generic link reachability but do not enforce glossary naming, heading-only term definitions, duplicate terms, `GLOSSARY-MAP.md` coverage, or cross-context shared-term documentation under `## Relationships`.
- **Operational fit.** The [live repository test](check-glossaries.test.mjs) checks both glossaries for zero findings. The checker reads files in batches and stops looking for uses once it finds every term. It runs read-only on Node 24 without network access, elevated privileges or credentials. Policy violations exit `1` and invalid configuration or CLI arguments exit `2`.
- **Upstream health and legal/security fit:** First-party Node standard-library implementation (`node:child_process`, `node:fs`, `node:fs/promises`, `node:path`, `node:process`, `node:url`, `node:util`) under the repository license with zero third-party runtime dependencies and no network boundary.
- **Update path:** Maintained in-repo alongside `standards/engineering/glossaries.md`; no independent dependency root or lockfile.
- **Verification:** `check-glossaries.test.mjs` verifies valid fixtures (`fixtures/good/`), live `standards/process/automation-glossary.md`, every failure rule (`fixtures/bad/` and synthetic in-memory cases), config overrides and path-traversal rejection, `docs/conventions/domain-driven-design.yaml` cascade, `--files-stdin` scoping, and `preflight.provider.v1` JSON output.
