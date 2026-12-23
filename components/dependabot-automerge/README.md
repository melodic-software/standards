# dependabot-automerge caller

Sync-managed thin caller for the `pr-automerge-dependabot.yml` reusable
workflow in `melodic-software/ci-workflows`
(`.github/workflows/pr-automerge-dependabot.yml@main`). The reusable arms
GitHub squash auto-merge on Dependabot non-major pull requests that satisfy the
merge tiers in the [dependabot-policy](../dependabot-policy/README.md), which
the reusable reads from this repository's `main`
(`components/dependabot-policy/policy.json`) when the target's
`docs/conventions/source-control.yaml` names `melodic-software/standards` as its
`standards_repository`.

One file serves public and private repositories. It is rendered from [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs):

| Manifest component | Source | Destination |
| --- | --- | --- |
| `dependabot-automerge-caller` | `dependabot-automerge.yml` | `.github/workflows/pr-automerge-dependabot.yml` |

Public repositories held it as `pr-automerge-dependabot-hosted.yml`. The manifest
lists that path under `previous-destinations`, so the sync deletes the old file.

It requires no other component: the policy (`fastTrack.own`,
`autoMerge.ecosystems`, `autoMerge.reviewOnly`) comes from standards, never from
a synced copy.

This caller is the fourth recorded exception to the rule that workflow callers
stay consumer-owned ([distribution contract](../../distribution/README.md#dependabot-automerge-caller-component));
the admission evidence below records why.

## Admission evidence

Per [component lifecycle](../../docs/component-lifecycle.md#admission-evidence):

- **Live consumers**: 6 public targets (`melodic-software/.github`,
  `agent-prompts`, `automation-console`, `ci-runner`,
  `claude-code-account-rotation`, `pr-pipeline-sandbox`) and 7 private targets
  (`claude-code-proxy`, `control-hub`, `dotfiles`, `github-iac`,
  `knowledge-corpus`, `provisioning`, `songwriting`).
  `ci-workflows` (hosts the reusable itself) and `azure-iac` (turns package
  auto-merge off, because a merge there can lead to a deploy) stay
  `locally-owned`.
  `standards` is the manifest source, not a target, and keeps its repo-local
  caller with explicit
  `review-only-dependencies: '["yaml"]'`.
- **Owner and outcome**: owned by the `standards` maintainers; `ci-workflows`
  maintainers own the reusable workflow. Problem: 14 hand-maintained thin
  callers drifted across repositories in comments, key order and permission
  wording (`melodic-software/control-hub#17`, Row 5). Acceptance: every managing target receives byte-exact caller bytes from
  `standards-sync`, and only one caller runs in each. Rollback: move the component to `locally-owned` for a target, or remove
  it from the manifest; deselection never deletes consumer files
  ([lifecycle](../../distribution/README.md#lifecycle)).
- **Delivery boundary**: exact materialization of the thin caller, matching
  `managed-files-guard` and `lychee-online`. Execution logic
  stays in `ci-workflows` via `@main`; policy data stays in
  `dependabot-policy`.
- **Alternatives and overlap**: hand-maintained callers drifted across 9
  variants. No other component owns
  `.github/workflows/pr-automerge-dependabot*.yml`.
- **Operational fit**: every managing target already executes this exact reusable
  workflow on every pull request under the same permissions (`contents: write`,
  `issues: read`, `pull-requests: write`), with zero secrets forwarded and a 10-minute
  callee timeout. Failure behavior: the reusable fails closed on unreadable
  metadata or policy and disarms any previously armed non-qualifying pull
  request.
- **Upstream health**: first-party workflow in `melodic-software/ci-workflows`;
  no third-party dependency added here.
- **Legal and security fit**: first-party YAML under the repository's license,
  covered by `components/runner-policy/policy.json`'s reviewed
  `approvedReusableWorkflowContracts` entry for
  `melodic-software/ci-workflows/.github/workflows/pr-automerge-dependabot.yml`
  and audited by zizmor through `npm run lint:distributed-workflows`.
- **Update path**: the reusable floats on `@main` per org policy; caller-shape
  changes land in one PR here and fan out via `standards-sync`.
- **Verification**: `dependabot-automerge.test.sh` checks parsed YAML shape,
  manifest wiring, the absence of any `requires` edge, and
  materialization + `actionlint`; `runner-policy-distribution-callers.test.mjs`
  proves the caller keeps the contract.
