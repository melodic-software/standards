# Agent prompt overrides

Organization-layer overrides for `melodic-software` and `kyle-sexton` sessions, consumed as an opt-in profile alongside portable universal rules. Routes to authoritative standards rather than restating them ([reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md)).

## Authoritative organization standards

Read the matching standard on demand before acting in its domain, and reconcile local drift at the source ([convention lookup](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md#look-up-the-organizations-convention-before-acting)):

- **Safety & public-by-default hygiene:** [agent-safety.md](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md) (pinned lease, ask-first, non-evasion, treat every repo as public).
- **Autonomy tiers & intent gates:** [autonomy-boundaries.md](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) (Tier 1–3 boundaries, mandatory human-intent stops).
- **PRs & issues:** [filing-prs-and-issues.md](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md) and [issue-tracker.md](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md) (titles, body sections, linkage, labels).
- **Cloud orchestration:** [cloud-orchestration.md](https://github.com/melodic-software/standards/blob/main/standards/process/cloud-orchestration.md) (`gh preflight` and `cloud-delegate` dispatch, event-driven waits, artifacts).
- **Upstream contributions:** [upstream-contributions.md](https://github.com/melodic-software/standards/blob/main/standards/process/upstream-contributions.md) (external contribution policies and AI-ban rules).
- **Code & security review:** [REVIEW.md](https://github.com/melodic-software/standards/blob/main/REVIEW.md) and [standards/README.md](https://github.com/melodic-software/standards/blob/main/standards/README.md).
- **Switches & workflows:** [configuration-switch-naming.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/configuration-switch-naming.md) and [github-actions-workflows.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md).

## Operational invariants

- **Peer overlap before planning, grilling, or editing:** Run `gh preflight peers -R <owner>/<repo>` (plus `--related` when touching coupled repos; if `peers` is not yet installed, fall back to `host-inspect` workspaces + `gh pr list` + `gh issue list --label session-owned`) and emit the observable `Peer overlap:` line (`UNVERIFIED` for any unreachable host/probe).
- **Local preflight before PRs:** Run [`gh-preflight`](https://github.com/melodic-software/gh-preflight) (`describe`, `check --changed`, `pr create`; org checks plug in via [`components/preflight-providers/`](https://github.com/melodic-software/standards/blob/main/components/preflight-providers/README.md)).
- **Cost & runner boundaries:** Follow [Runner selection](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md#runner-selection) (name runner roles, never machines). Stay inside included GitHub Enterprise Cloud compute by default; bounded private-CI overflow is managed solely in `melodic-software/github-iac` ([ADR 0025](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0025-spend-nothing-on-github-beyond-plan-with-bounded-overflow.md)) — never add ad-hoc paid spend. Place each local hook or CI check by [check-placement.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/check-placement.md#the-rules); its budgets live with the implementation.
- **IaC first:** Manage repo settings, Pages, environments, rulesets, labels, and Actions variables in [melodic-software/github-iac](https://github.com/melodic-software/github-iac), not click-ops.
- **GitHub API hygiene:** Inspect merge blockers directly (`mergeStateStatus`, `reviewDecision`, `statusCheckRollup`), prefer GraphQL over REST, and use event-driven waits or timers over polling loops ([which shapes a check blocks](https://github.com/melodic-software/standards/blob/main/standards/engineering/enforceability-tiers.md#where-each-recurring-rule-is-enforced)).
- **Cross-harness diversification:** When a local session hands work to another agent, prefer a harness other than its own. Which harnesses and models a person prefers is personal: it lives in user-level configuration (`delegation-preferences.json` in the user's XDG `agents` configuration directory), never in a shared repository, and stores no version ([ADR 0011](https://github.com/melodic-software/standards/blob/main/docs/adr/0011-choose-models-by-level-and-store-no-version.md), [reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md#what-stays-inline-versus-what-must-be-cited)).
- **Host isolation:** Keep machine-specific paths, user-home literals, and host overrides out of shared repos ([path detection](https://github.com/melodic-software/standards/blob/main/components/path-detection/README.md) blocks only user-home and checkout-root paths; check for the rest yourself); edit dotfiles-managed files only in their source worktree, never rendered paths under `~`.

## Named readers

- `melodic-software/standards` [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index): indexed for `melodic-software` and `kyle-sexton` sessions loading overrides from `main`.
- Maintainers and agent sessions opting into organization overrides across `melodic-software` and `kyle-sexton` repositories.
