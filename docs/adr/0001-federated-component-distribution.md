# Give each shared concern one owning repository and never patch its copies

Quality policy used to be copied between repositories; the copies drifted, and it was unclear which repository owned a change. Each concern now has one owner, listed under [Ownership boundaries](../../README.md#ownership-boundaries), so a change is made in one place and reaches every repository that has not opted out. Consumers read the owner's files by reference or at run time where their tools allow; otherwise the sync copies them byte for byte. There is no partial layer: a managed file is either fully synced or fully locally owned. A consumer that needs different content changes the source or owns the whole component, with the reason in the `reason` field of its [sync-manifest](../../distribution/sync-manifest.yml) entry.

## Considered options

- **Copies grouped in a generic `modules/` tree.** The earlier approach: copies drifted and unrelated capabilities were mixed.
- **An append file merged at sync.** No consumer had shown an addition that was not better made at the source, and one source would become many partly merged copies that diverge silently. Reopen only for a consumer-only addition that cannot be a source change.
- **Templates, receipts or lock files in consumers.** Every consumer would carry bookkeeping that the sync manifest already holds. A target that needs a variant gets its own source file.
- **Keep Claude Code audit plugins here.** That imposes our policy on repositories we do not control, or makes each of them duplicate the rule. They ship from [`claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins), with defaults that yield to the adopter's policy.
- **Load shared git hooks from `claude-code-plugins`.** Also an earlier approach. They now live here so that they depend on no agent tool or plugin repository ([#1358](https://github.com/melodic-software/standards/pull/1358)).

## Consequences

- Run-time readers follow `main` by default, so a merge here reaches them without a consumer pull request.
- That is also the main risk: each merge reaches every reader at once, so a bad one can break all of them before anyone has seen it in one. Calls to `ci-workflows` at `@main` carry the same risk, and there [one change](https://github.com/melodic-software/ci-workflows/pull/1680) stopped at least 310 runs in 12 repositories on 2026-12-20, counted from our run history. [Google](https://sre.google/workbook/configuration-design/), [Cloudflare](https://blog.cloudflare.com/fail-small-resilience-plan/) and [CrowdStrike](https://www.crowdstrike.com/en-us/blog/falcon-content-update-preliminary-post-incident-report/) advise a gradual rollout for configuration, [Microsoft](https://learn.microsoft.com/en-us/azure/governance/policy/how-to/policy-safe-deployment-practices) for central policy, and [GitLab](https://docs.gitlab.com/ci/components/) advises against moving references to shared CI components. The first three write about production systems; applying them to CI is our inference.
- A one-line edit to a managed copy fails the consumer's pull request. A repository may still add its own separate config file where the reader combines it with the shared one, as the synced comment policy and the run-time Lychee and typos configs allow.
