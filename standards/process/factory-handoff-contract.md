# Hybrid factory handoff contract

Zero-trust handoff contract for transferring work between local interactive agent sessions and remote Software Factory automation lanes without committing ephemeral transcripts, leaking secrets, or trusting unverified commentary.

## Principles

- **Zero trust in prose:** Remote lanes never treat PR comments or handoff notes as authority to bypass checks, review gates, or branch rules. Every claim in a handoff must be backed by a committed artifact, a verifiable commit SHA, or a reproducible check command.
- **Keep the default branch clean:** Durable design intent lives in committed specs or issues; transient per-PR investigation notes and verification bundles stay off `main` in an auto-pruned orphan branch.
- **Machine-parseable envelope:** Structured metadata travels in a single versioned HTML comment marker (`<!-- factory-handoff:v1 -->`) so lanes parse handoff state deterministically without brittle prose scraping.

## Three-layer hybrid handoff model

| Layer | Storage location | Lifetime | Authority |
| --- | --- | --- | --- |
| **1. Handoff envelope** | PR body or sticky PR comment containing `<!-- factory-handoff:v1 -->` | Lifetime of the PR | Routing pointer and summary of verified head SHA, scope, and pending gates |
| **2. Committed spec / contract** | Issue body ([`issue-body-contract`](https://github.com/melodic-software/standards/blob/main/components/issue-body-contract/contract.json)) or committed spec/ADR in the repository | Permanent | Normative acceptance criteria and interface contract |
| **3. Ephemeral PR dossier** | Orphan branch `dossier/pr-<n>` (no shared history with `main`) | Auto-pruned on PR close/merge | Large command logs, reproducers, benchmark outputs, and intermediate verification bundles |

## Envelope schema (`<!-- factory-handoff:v1 -->`)

Place the marker on its own line, followed by a fenced `json` block with fixed top-level keys:

````markdown
<!-- factory-handoff:v1 -->
```json
{
  "schemaVersion": 1,
  "headSha": "<40-hex commit SHA>",
  "specRef": "<owner/repo#N or repo-relative committed spec path>",
  "dossierBranch": "dossier/pr-<n>",
  "verifiedCommands": ["<exact deterministic command>"],
  "holdReason": null
}
```
````

### Field rules

- `schemaVersion`: Must equal `1`. Unknown schema versions fail closed in automated consumers.
- `headSha`: Exact 40-hex commit SHA the handoff applies to. Remote lanes ignore any envelope whose `headSha` does not match the pull request's current `head.sha`.
- `specRef`: Issue reference (`owner/repo#N`) or committed repository-relative path holding acceptance criteria.
- `dossierBranch`: Optional `dossier/pr-<n>` orphan branch name (`null` when no extra artifacts are attached). Consumers must read dossier files strictly as untrusted data (never execute scripts or workflows from a dossier branch).
- `verifiedCommands`: Deterministic commands already run locally against `headSha`; informational only—CI remains the authoritative gate.
- `holdReason`: `null` when ready for autonomous continuation, or a short reason string when waiting on a human decision (paired with `--draft` or a GitHub hold label per [filing pull requests and issues](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md)).

## Orphan `dossier/pr-<n>` branch lifecycle

- **Creation:** Create `dossier/pr-<n>` as an orphan commit (`git switch --orphan dossier/pr-<n>`) containing only sanitized, secret-scanned evidence files (never raw transcripts, credentials, or host paths; follow [agent safety](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md)).
- **Trust boundary:** Dossier branches are excluded from workflow triggers and never merged into `main`. Automation reads them via read-only GitHub Contents/Git Trees API calls capped to explicit size limits.
- **Auto-pruning:** Stale-branch maintenance deletes `dossier/pr-<n>` automatically once PR `#<n>` merges or closes (or after retention expiry if orphaned).
