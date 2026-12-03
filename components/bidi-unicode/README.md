# Bidirectional and invisible Unicode scanner

Deterministic scanner blocking hidden bidirectional overrides, directional isolates, zero-width formatting marks, byte-order marks, and Unicode tag characters (`MITRE ATLAS AML.CS0041`, [AI-generated code review criteria](../../standards/review/ai-generated-code.md#security-specific)).

## Blocked codepoint ranges

| Range | Category | Risk |
|---|---|---|
| `U+202A`–`U+202E` | BiDi embedding and override | Reorders rendered code or review diffs (Trojan Source) |
| `U+2066`–`U+2069` | BiDi isolates | Hides control flow or comments from reviewers |
| `U+200B`–`U+200F` | Zero-width and directional marks | Conceals hidden instructions in agent config files |
| `U+FEFF` | Byte-order mark / zero-width no-break space | Smuggles invisible characters mid-file |
| `U+E0000`–`U+E007F` | Unicode tag block | Encodes invisible ASCII prompt-injection payloads |

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run lint:bidi-unicode` / `npm run test:bidi-unicode`) and `melodic-software/ci-workflows` (`factory-checks.yml` Wave 2.2/2.3 gate).
- **Owner and outcome:** Owned by `melodic-software/standards`; blocks hidden prompt-injection and Trojan Source characters deterministically with zero LLM tokens. Rollback removes the invocation from `package.json` and workflow callers.
- **Delivery boundary:** Zero-dependency Node ESM policy entrypoint owned in `standards`; reusable CI execution wraps it from `ci-workflows`.
- **Alternatives and overlap:** Existing linters (`markdownlint`, `biome`, `ruff`, `shellcheck`) do not uniformly reject Unicode tag blocks (`U+E0000`–`U+E007F`) or invisible characters across `.md`, `.yml`, `.json`, and prompt files.
- **Operational fit:** Verified across all 509 tracked files in `melodic-software/standards` with 0 findings in under 100 ms, requiring read-only workspace access and zero network calls.
- **Upstream health & legal/security fit:** First-party Node standard-library script (`node:fs/promises`, `node:child_process`, `node:path`) with zero third-party packages.
- **Enforcement rollout:** Begins blocking immediately because live-consumer observation on `melodic-software/standards` already proved 0 false positives across the full tracked tree.
