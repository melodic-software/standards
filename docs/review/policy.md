# Review policy

Repository-specific review policy for `melodic-software/standards` (the normative organization SSOT for repository-quality policy, synced workflow callers, model levels, Dependabot tiers, trusted-actor lists, and runner policy). Inherits the organization four-axis baseline and owner stop contract in [`standards/review/policy-defaults.md`](../../standards/review/policy-defaults.md).

## Risk

- **Org-wide fan-out and takeover controls:** Edits under `distribution/sync-manifest.yml`, `components/trusted-actors/`, `components/dependabot-policy/`, `components/model-routing/`, `components/pr-review/`, `components/pr-unblock/`, `components/red-main-recovery/`, `REVIEW.md`, or `standards/review/policy-defaults.md` propagate across the entire organization. Treat weakened trust boundaries, loosened actor allowlists, or broadened Dependabot auto-merge tiers as full-severity findings.
- **Runner cost policy (no paid Actions use):** Every synced workflow caller names the [`runner-policy` expression](../../components/runner-policy/README.md#naming-the-managed-fleet-label-directly) for its job class, so an organization variable selects the runner in private repositories, and uses `ubuntu-24.04` / `ubuntu-slim` in public ones. Private hosted jobs may use only the plan's included compute ([`github-iac` ADR 0008](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0008-zero-hosted-actions-billing-posture.md)). Never introduce a synced caller that hardcodes a hosted runner for private repositories without a reviewed `runner-policy` exception.
- **Public-repository hygiene:** Never leak private infrastructure details, credentials, or machine-specific paths outside test fixtures explicitly excluded by `automation.json`.

## Architecture

- **Federated ownership boundaries:** Keep org policy choices here ([ADR 0001](../adr/0001-federated-component-distribution.md)); keep Claude Code plugins any organization could adopt in [`melodic-software/claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins), and git hooks and scripts that need no agent tool here; keep reusable workflow execution engines in [`melodic-software/ci-workflows`](https://github.com/melodic-software/ci-workflows); keep each synced component either byte-for-byte managed or wholly locally owned, never patched ([ADR 0001](../adr/0001-federated-component-distribution.md)).
- **Cohesive component slices:** Each capability under `components/<capability>/` owns its docs, schemas, fixtures, and contract tests. All workflow-caller, destination-path, repo-contract, runner-policy, markdown, and context-budget tests must pass.

## Decisions

- Escalate changes to org-wide autonomy boundaries, the owner stop contract, the model that a level stands for, the level or provider that a stage uses, canary vs `@stable` channel assignments, or new mandatory org-wide sync components.
- Routine fixture additions, contract-test hardening, documentation fixes, and synced-caller updates aligned with an approved plan proceed autonomously.

## Break-glass

- Red-`main` recovery reverts and urgent security-policy or broken-caller rollbacks labeled `break-glass` may bypass non-security ceremony once all contract test suites pass.
- Break-glass never relaxes runner-cost guards, trusted-actor integrity, or fail-closed self-edit review on `REVIEW.md`, `standards/review/policy-defaults.md`, or `docs/review/policy.md`.
