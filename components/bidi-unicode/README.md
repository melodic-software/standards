# Bidirectional and invisible Unicode scanner

Deterministic scanner blocking hidden bidirectional overrides, directional isolates, zero-width formatting marks, NUL bytes in text files, variation-selector smuggling, byte-order marks, and Unicode tag characters (`MITRE ATLAS AML.CS0041`, [AI-generated code review criteria](../../standards/review/ai-generated-code.md#security-specific)).

## Blocked codepoint ranges

| Range | Category | Risk |
|---|---|---|
| `U+0000` | NUL byte in text file | Truncates or hides git diffs to exempt poisoned text files |
| `U+061C` | Arabic letter mark (BiDi control) | Reorders rendered identifiers or strings (CVE-2021-42574) |
| `U+200B`–`U+200F` | Zero-width and directional marks | Conceals hidden instructions in agent config files |
| `U+202A`–`U+202E` | BiDi embedding and override | Reorders rendered code or review diffs (Trojan Source) |
| `U+2060`–`U+2064` | Word joiner and invisible operators | Renders invisibly in prose and code |
| `U+2066`–`U+2069` | BiDi isolates | Hides control flow or comments from reviewers |
| `U+FE00`–`U+FE0F`, `U+E0100`–`U+E01EF` | Variation selectors | Smuggles arbitrary invisible byte payloads |
| `U+FEFF` | Byte-order mark / zero-width no-break space | Smuggles invisible characters or UTF-16 BOM mid-file |
| `U+E0000`–`U+E007F` | Unicode tag block | Encodes invisible ASCII prompt-injection payloads |

## Admission evidence

- **Live consumer:** `melodic-software/standards` (enforced in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:bidi-unicode` and `npm run lint:bidi-unicode`) and `melodic-software/ci-workflows` (`run-checks.yml` gate).
- **Owner and outcome:** Owned by `melodic-software/standards`; blocks hidden prompt-injection and Trojan Source characters deterministically with zero LLM tokens. Rollback removes the scripts from `package.json`, their entries in `.github/capabilities/ci-tools/run-policies.ts`, and the import in `components/policy-ratchets/lib/code-scanners.mjs`.
- **Delivery boundary:** Zero-dependency Node ESM policy entrypoint owned in `standards`; reusable CI execution wraps it from `ci-workflows`.
- **Alternatives and overlap:** Existing linters (`markdownlint`, `biome`, `ruff`, `shellcheck`) do not uniformly reject Unicode tag blocks, variation-selector smuggling, UTF-16 BOM payloads, or NUL-byte evasion across `.md`, `.yml`, `.json`, and prompt files.
- **Operational fit:** Rejects non-UTF-8 tracked filenames and missing tracked files (fail-closed), skips non-regular entries (`lstat().isFile()`, preventing crashes on submodules and symlinks), skips known binary extensions and `.gitattributes`-declared binaries (`binary`/`-text`) read strictly from a trusted base tree (`--attr-source`, `origin/$GITHUB_BASE_REF`, or `origin/HEAD`, never the untrusted PR working tree) for non-text paths while always scanning known text/code/config/agent-instruction/shell paths and failing closed (`unclassified-non-utf8`) on unclassified non-UTF-8 files, decodes UTF-16 LE/BE BOM files before scanning, and verified 0 findings across all tracked files in `melodic-software/standards` with read-only access and zero network calls.
- **Upstream health & legal/security fit:** First-party Node standard-library script (`node:fs/promises`, `node:child_process`, `node:path`) with zero third-party packages.
- **Enforcement rollout:** Begins blocking immediately because live-consumer observation on `melodic-software/standards` already proved 0 false positives across the full tracked tree.
