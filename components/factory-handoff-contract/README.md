# Factory handoff contract

[`schema.json`](schema.json) is the single normative source of truth for the
`<!-- factory-handoff:v1 -->` zero-trust handoff envelope used when transferring work between
local interactive agent sessions and remote Software Factory automation lanes.
[`validate.mjs`](validate.mjs) provides a zero-dependency, zero-I/O validator and thin CLI
enforcing the schema.

## Two-layer hybrid handoff model

| Layer | Storage location | Lifetime | Authority |
| --- | --- | --- | --- |
| **1. Handoff envelope** | PR body or sticky PR comment containing `<!-- factory-handoff:v1 -->` | Lifetime of the PR | Routing pointer and summary of verified head SHA, scope, and pending gates |
| **2. Committed spec / contract** | Issue body ([`issue-body-contract`](../issue-body-contract/contract.json)) or committed spec/ADR in the repository | Permanent | Normative acceptance criteria and interface contract |

Large sanitized logs, reports, and intermediate verification bundles attach as native GitHub Issue
Artifacts rather than ephemeral orphan Git branches.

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
