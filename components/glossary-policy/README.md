# Glossary policy

Declarative configuration ([`policy.json`](policy.json), [`policy.schema.json`](policy.schema.json)) and zero-dependency Node ESM validator enforcing the deterministic rules of [glossaries](../../standards/engineering/glossaries.md): canonical file names, heading-based term entries with GitHub anchors, plain metadata markers, byte budgets, local link and anchor integrity, multi-glossary map coverage, and shared-term relationship documentation.

Judgment calls—such as whether a concept belongs in the glossary or belongs in prose—remain with reviewers and AI review stages.

## Usage

```sh
node components/glossary-policy/check-glossaries.mjs --repo .
```

Options:

- `--repo <dir>` (alias `--root <dir>`): repository root to scan (defaults to `.`).
- `--config <file>`: explicit JSON override file conforming to [`policy.schema.json`](policy.schema.json).
- `--files-stdin`: read newline-delimited repo-relative paths from stdin and scope reported findings to changed glossaries, linked Markdown targets, or repo-wide config/map edits.
- `--json`: emit `{ ok, stats, findings }` JSON output.
- `--format text|json|preflight`: choose human-readable text, JSON summary, or [`preflight.provider.v1`](../preflight-providers/README.md) diagnostics JSON.

## Configuration cascade

All defaults live in [`policy.json`](policy.json) with zero hardcoded repository names in the engine. Layers merge in ascending precedence:

1. Component defaults in [`policy.json`](policy.json).
2. Optional `docs/conventions/domain-driven-design.yaml` (`glossary_file` and `glossary_map_file`).
3. Optional `.github/glossary-policy.json` (repo-local overrides matching [`policy.schema.json`](policy.schema.json)).
4. Explicit `--config <file>` CLI override.

Overrides reject unknown keys, non-filename `glossaryFileName` / `glossaryMapFileName` values, and any path traversal (`..` or absolute paths).

## Checked rules

- `misnamed-glossary-file`: flags non-canonical casing (such as `glossary.md` or `glossary-map.md`) unless explicitly declared in `additionalGlossaryPaths`.
- `empty-glossary`: flags a glossary with zero term entries at configured `entryHeadingLevels`.
- `duplicate-term-in-file`: flags repeated normalized term headings in the same glossary.
- `bold-term-definition`: flags bold-colon term definitions (`**Term**: ...`) that omit GitHub heading anchors.
- `emphasis-avoid-marker`: flags emphasized avoid markers (`_Avoid_:`, `**Avoid:**`) instead of plain `Avoid:`.
- `table-term-definition`: flags Markdown table term definitions instead of heading entries.
- `glossary-max-bytes`: flags glossaries exceeding `maxBytes` (default `8192` bytes).
- `broken-relative-link` and `broken-link-anchor`: verifies every local relative Markdown link in glossaries and `GLOSSARY-MAP.md` resolves to a tracked file and matching GitHub heading slug.
- `missing-glossary-map`, `map-missing-contexts-section`, `map-non-glossary-link`, `unmapped-glossary`: enforces `GLOSSARY-MAP.md` when more than one canonical glossary exists and ensures bidirectional coverage.
- `missing-relationships-section` and `undocumented-shared-term`: requires terms defined in more than one mapped glossary to be named under `## Relationships`.

## Admission evidence

- **Live consumer:** `melodic-software/standards` consumes this component via `.github/glossary-policy.json` (validating [`standards/process/automation-glossary.md`](../../standards/process/automation-glossary.md)), `npm run lint:glossary-policy`, `npm run test:glossary-policy` (wired into `check-policies` via `.github/capabilities/ci-tools/run-policies.ts`), and the `glossary-policy` provider entry in [`components/preflight-providers/manifest.json`](../preflight-providers/manifest.json).
- **Owner and outcome:** Owned by `melodic-software/standards`. Enforces every deterministic rule of [`standards/engineering/glossaries.md`](../../standards/engineering/glossaries.md) with actionable location and root-cause remediation messages while keeping semantic term selection out of static tooling. Rollback removes `components/glossary-policy/`, `.github/glossary-policy.json`, the `package.json` and `run-policies.ts` entries, and the `glossary-policy` entry in `components/preflight-providers/`.
- **Delivery boundary:** Zero-dependency Node ESM policy engine and JSON Schema owned in `melodic-software/standards`, exposed to local preflight through `components/preflight-providers/` so one implementation governs both CI and local developer/agent checks.
- **Alternatives and overlap:** Generic Markdown linters (`markdownlint-cli2`, `lychee`) check Markdown syntax and generic link reachability but do not enforce glossary naming, heading-only term definitions, duplicate terms, byte budgets, `GLOSSARY-MAP.md` coverage, or cross-context shared-term documentation under `## Relationships`.
- **Operational fit:** Exercised directly against `melodic-software/standards` (`standards/process/automation-glossary.md`, 8 terms, 0 findings, <50 ms runtime). Read-only, zero network calls, zero elevated privileges, zero credentials, and cross-platform on Node 24. Fails closed with exit code `1` on policy violations and exit code `2` on invalid configuration or CLI arguments.
- **Upstream health and legal/security fit:** First-party Node standard-library implementation (`node:child_process`, `node:fs`, `node:fs/promises`, `node:path`, `node:process`, `node:url`, `node:util`) under the repository license with zero third-party runtime dependencies and no network boundary.
- **Update path:** Maintained in-repo alongside `standards/engineering/glossaries.md`; no independent dependency root or lockfile.
- **Verification:** `check-glossaries.test.mjs` verifies valid fixtures (`fixtures/good/`), live `standards/process/automation-glossary.md`, every failure rule (`fixtures/bad/` and synthetic in-memory cases), config overrides and path-traversal rejection, `docs/conventions/domain-driven-design.yaml` cascade, `--files-stdin` scoping, and `preflight.provider.v1` JSON output.

## Enforcement rollout

**Blocking** in `melodic-software/standards` immediately upon admission: live observation against `melodic-software/standards` (`.github/glossary-policy.json` covering `standards/process/automation-glossary.md`) passes with 0 findings, so no separate advisory baseline period is required. Consumer repositories adopt via `gh-preflight` (`glossary-policy` provider) or CI invocation after confirming their existing glossaries pass.
