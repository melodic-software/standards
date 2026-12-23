# Factory handoff contract

[`schema.json`](schema.json) is the single normative source of truth for the
`<!-- factory-handoff:v1 -->` zero-trust handoff envelope used when transferring work between
local interactive agent sessions and remote Software Factory automation lanes.
[`validate.mjs`](validate.mjs) provides a zero-dependency, zero-I/O validator and thin CLI
enforcing the schema.

## Three-layer hybrid handoff model

| Layer | Storage location | Lifetime | Authority |
| --- | --- | --- | --- |
| **1. Handoff envelope** | PR body or sticky PR comment containing `<!-- factory-handoff:v1 -->` | Lifetime of the PR | Routing pointer and summary of verified head SHA, scope, and pending gates |
| **2. Committed spec / contract** | Issue body ([`issue-body-contract`](../issue-body-contract/contract.json)) or committed spec/ADR in the repository | Permanent | Normative acceptance criteria and interface contract |
| **3. Ephemeral PR dossier** | Orphan branch `dossier/pr-<n>` (no shared history with `main`) | Auto-pruned on PR close/merge | Large command logs, reproducers, benchmark outputs, and intermediate verification bundles |

## Trust boundaries and lifecycle

- **Zero trust in prose:** Remote lanes never treat PR comments or handoff notes as authority to
  bypass checks, review gates, or branch rules. `verifiedCommands` is informational only; CI
  remains the authoritative gate.
- **Head SHA binding:** Automated consumers pass `--expected-head-sha <head.sha>` (or
  `expectedHeadSha` programmatically) and fail closed whenever `headSha` does not match the pull
  request's current `head.sha`, or when `schemaVersion` is unknown.
- **Human holds:** A non-null `holdReason` signals waiting on a human decision and pairs with
  draft status or a GitHub hold label per
  [`filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md).
- **Orphan `dossier/pr-<n>` branches:**
  - Create as an orphan commit (`git switch --orphan dossier/pr-<n>`) containing only sanitized,
    secret-scanned evidence files (never raw transcripts, credentials, or host paths; follow
    [`agent-safety.md`](../../standards/process/agent-safety.md)).
  - Dossier branches are excluded from workflow triggers and never merged into `main`. Automation
    reads them strictly as untrusted data via read-only GitHub Contents/Git Trees API calls capped
    to explicit size limits—never executing scripts or workflows from them.
  - Stale-branch maintenance deletes `dossier/pr-<n>` automatically once PR `#<n>` merges or
    closes (or after retention expiry if orphaned).

## Usage

```bash
# Validate a markdown PR body or comment containing <!-- factory-handoff:v1 -->
node components/factory-handoff-contract/validate.mjs \
  --file components/factory-handoff-contract/fixtures/good/handoff.md

# Enforce exact PR head SHA binding and emit JSON output
node components/factory-handoff-contract/validate.mjs \
  --file components/factory-handoff-contract/fixtures/good/handoff.md \
  --expected-head-sha 0123456789abcdef0123456789abcdef01234567 \
  --json
```

Programmatic callers import `extractHandoffEnvelope`, `validateHandoffEnvelope`, and
`parseAndValidateHandoffMarkdown` from [`validate.mjs`](validate.mjs) without performing I/O.

## Ownership

Owner: the standards maintainers. Rollback: revert the admitting pull request; `schema.json` and
`validate.mjs` are self-contained with zero downstream sync-manifest consumers today.
