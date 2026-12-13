# Agent prompt overrides

Organization-layer overrides for `melodic-software` and `kyle-sexton` agent sessions. Consumed as an opt-in profile in the Agent Prompts Composer (or pasted directly into `## Overrides`) alongside the portable universal operating rules. This file routes to authoritative standards rather than restating them ([reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md)).

## Authoritative organization standards

Read the matching standard on demand before acting in its domain:

- **Safety and public-by-default hygiene:** [agent-safety.md](https://github.com/melodic-software/standards/blob/main/standards/process/agent-safety.md) (pinned `--force-with-lease=<branch>:<sha>`, ask-first actions, never reshaping denied commands, treating every repository as public).
- **Autonomy tiers and intent gates:** [autonomy-boundaries.md](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md) (Tier 1 autonomous-safe, Tier 2 proposal-only, Tier 3 human-intent mandatory).
- **Pull requests and issues:** [filing-prs-and-issues.md](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md) and [issue-tracker.md](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md) (house style, required body sections, issue linkage, and label taxonomy).
- **Code and security review criteria:** [REVIEW.md](https://github.com/melodic-software/standards/blob/main/REVIEW.md) and the full catalog in [standards/README.md](https://github.com/melodic-software/standards/blob/main/standards/README.md).
- **Configuration switches and workflows:** [configuration-switch-naming.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/configuration-switch-naming.md) and [github-actions-workflows.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/github-actions-workflows.md).

## Operational invariants

- **Cost and runner boundaries:** Follow [components/runner-policy/README.md](https://github.com/melodic-software/standards/blob/main/components/runner-policy/README.md) (private repositories default to self-hosted runners to avoid billable GitHub-hosted Actions minutes, while preserving reviewed hosted-execution exceptions and required hosted boundaries for privileged jobs). Keep local git hooks at or under 3 seconds; move heavier checks to CI.
- **Infrastructure-as-code first:** Manage GitHub repository settings, GitHub Pages, deployment environments, rulesets, labels, and governed Actions variables in [melodic-software/github-iac](https://github.com/melodic-software/github-iac) rather than click-ops changes in repository settings.
- **GitHub API hygiene:** Inspect merge blockers directly (`mergeStateStatus`, `reviewDecision`, `statusCheckRollup`), prefer GraphQL over REST where supported, and use event-driven waits or timers rather than tight polling loops.
- **Host isolation:** Keep machine-specific paths, user-home literals, and local host overrides out of shared repositories; edit dotfiles-managed host files only through their source repository worktree rather than rendered files under `~`.
