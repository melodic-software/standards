# Pin actions of other publishers to a commit, and let our own follow v1

Every action of another publisher, official vendors included, is written with its full commit and its full version as a comment. Our own actions and reusable workflows follow [`@v1`](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0009-canary-shared-workflows-here-and-promote-a-v1-tag.md), which moves only after a canary passes. No repository keeps an `actions.lock`.

The reason is upkeep and delay: every change of a shared action needed a new lockfile in each caller, which made 18 to 51 lockfile commits a week in each of six repositories before this decision, and our own changes arrived only with the next of them. One written form now also covers workflows and composite actions alike, which a lockfile [cannot do](https://docs.zizmor.sh/usage/#workflow-lockfiles).

## Considered options

- **Keep `actions.lock` with readable tags:** the stronger protection, and GitHub's recommendation; given up knowingly, at the cost listed below.
- **Keep official vendors on major tags without a lockfile:** a moved tag would run at once in every repository.
- **Pin our own actions by commit too:** rapid churn requires a repin pull request in every caller.
- **Keep our own actions at `@main`:** without a lockfile, a broken merge reaches every caller before the canary catches it.

## Consequences

What gets weaker without the lockfile:

- GitHub calls a lockfile ["the strongest protection available"](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions), which "supersedes SHA pinning for repositories that adopt it".
- A lockfile [also locks nested actions](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles#how-do-lockfiles-compare-with-sha-pinning). A commit pin fixes only the action it names: what that action calls by tag can still move.
- At run time, a lockfile also rejects a commit that exists only in a fork and a source repository that was replaced. Afterwards only zizmor's `impostor-commit` looks for fork commits, in an audit and not before each run.
- Dependabot [creates no alerts](https://docs.github.com/en/actions/reference/security/secure-use#monitoring-the-actions-in-your-workflows) for actions pinned to a commit.
- Our own actions change between two runs of a caller without a pull request there, also in jobs that deploy with production credentials (owner decision 2027-01-02). Only the release App can move `v1`.

The [fleet audit](../../components/zizmor/README.md#fleet-sweep) replaces the alerts: it runs zizmor online, with [`known-vulnerable-actions`](https://docs.zizmor.sh/audits/#known-vulnerable-actions). It is not equal to them. zizmor looks up the version through the tags of the pinned commit, so it reports nothing for a commit without a tag. For nested actions, which zizmor does not read, the audit has [a check of its own](../../components/zizmor/README.md#nested-actions): it reports an action whose nested action is not pinned, but does not stop a run. Every run checks every repository, changed or not.

By decision, updates of platform vendors take no cooldown; updates of other publishers wait 7 days. The [Dependabot policy](../../components/dependabot-policy/README.md#merge-tiers-for-dependabot-pull-requests) says who belongs to which tier.

In `ci-workflows`, `github-iac` requires a commit for every action.

## Confirmation

Enforced by [`.github/zizmor.yaml`](../../.github/zizmor.yaml), [`require-sha-pins`](../../components/policy-ratchets/lib/sha-pins.mjs) and [`runner-policy`](../../components/workflow-contracts/README.md).
