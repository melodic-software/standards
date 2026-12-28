# Review policy

Repository-specific review policy for `melodic-software/standards` (the normative organization SSOT for repository-quality policy, synced workflow callers, model levels, Dependabot tiers, trusted-actor lists, and runner policy). Inherits the organization four-axis baseline and owner stop contract in [`standards/review/policy-defaults.md`](../../standards/review/policy-defaults.md).

## Risk

- **Org-wide fan-out and takeover controls:** Edits under `distribution/sync-manifest.yml`, `components/trusted-actors/`, `components/dependabot-policy/`, `components/model-routing/`, `components/pr-review/`, `components/pr-unblock/`, `components/red-main-recovery/`, `REVIEW.md`, or `standards/review/policy-defaults.md` propagate across the entire organization. Treat weakened trust boundaries, loosened actor allowlists, broadened Dependabot auto-merge tiers, or synced callers adding unstated runs to private repositories as full-severity findings.
- **Public-repository hygiene:** Never leak private infrastructure details, credentials, or machine-specific paths outside test fixtures explicitly excluded by `automation.json`.

## Architecture

- **Federated ownership boundaries:** Keep org policy choices here ([Ownership boundaries](../../README.md#ownership-boundaries)); keep Claude Code plugins any organization could adopt in [`melodic-software/claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins), and git hooks and scripts that need no agent tool here; keep reusable workflow execution engines in [`melodic-software/ci-workflows`](https://github.com/melodic-software/ci-workflows); add only the synced copies that [ADR 0012](../adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md) allows, and keep each synced component either byte-for-byte managed or wholly locally owned, never patched.
- **Cohesive component slices:** Each capability under `components/<capability>/` owns its docs, schemas, fixtures, and contract tests. All workflow-caller, destination-path, repo-contract, runner-policy, markdown, and context-budget tests must pass.

## Decisions

- Escalate changes to org-wide autonomy boundaries, the owner stop contract, the model that a level stands for, the level or provider that a stage uses, or new mandatory org-wide sync components.
- Routine fixture additions, contract-test hardening, documentation fixes, and synced-caller updates aligned with an approved plan proceed autonomously.

## Break-glass

- Red-`main` recovery reverts and urgent security-policy or broken-caller rollbacks labeled `break-glass` may bypass non-security ceremony once all contract test suites pass.
- Break-glass never relaxes runner-cost guards, trusted-actor integrity, or self-edit review on `REVIEW.md`, `standards/review/policy-defaults.md`, or `docs/review/policy.md`.
