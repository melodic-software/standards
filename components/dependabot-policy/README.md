# Dependabot policy

Read-only enforceable contract for `.github/dependabot.yml`, checking batching (`groups`), release soak (`cooldown`), cadence (`schedule`), and open-PR caps (`open-pull-requests-limit`) against [`policy.json`](policy.json) ([`policy.schema.json`](policy.schema.json), [`dependabot-policy.schema.json`](dependabot-policy.schema.json)). See [`THREAT-MODEL.md`](THREAT-MODEL.md) for security boundaries and residual risks.

```sh
node components/dependabot-policy/dependabot-policy.mjs --root . --repository melodic-software/standards
```

## Readers

Not synced downstream. Every reader takes [`policy.json`](policy.json) from a `standards` checkout, `main` by default. A reader that cannot read it merges nothing, routes the pull request to AI review, or stops with an error. The automerge, review and `bump-versions` readers accept it only in a repository whose `automation.json` sets `conventions.standardsRepository: "melodic-software/standards"` (or legacy `docs/conventions/source-control.yaml` sets `standards_repository: melodic-software/standards` during migration):

- `ci-workflows` `pr-automerge-dependabot.yml`, `pr-automerge-dependabot-queue.yml` and `pr-automerge-dependabot-fleet.yml`: read `trustTiers`, `autoMerge.ecosystems` and `autoMerge.reviewOnly` to decide what merges.
- `ci-workflows` `review-pull-request.yml`: reads the same keys to decide which Dependabot pull requests skip AI review.
- `ci-workflows` `bump-versions`: reads default `cooldownDays` when `.github/version-bump/policy.yaml` sets none.
- `ci-workflows` `repin-actions-lock`, which `sync-standards.yml` runs: reads `autoMerge.publishers`, `cooldownDays` and `fastTrack` to decide which official action releases a lockfile takes, and when.
- `ci-workflows` `check-managed-files`: passes it to the same lockfile code to check the lock changes of a standards sync pull request.
- `claude-code-plugins` `on-pull-request-merge.yml` and `pr-require-checks.yml` (`.github/scripts/pr-pipeline/dependabot-policy.mjs`): read `trustTiers`, `autoMerge` and `fastTrack` to decide which Dependabot pull requests need an AI review.
- `claude-code-plugins` skill `/source-control:babysit-prs`: reads `fastTrack.own` and `autoMerge.reviewOnly` to decide which Dependabot pull requests it may merge. It takes the repository name only from `standards_repository` in `docs/conventions/source-control.yaml`; it does not read `automation.json`. Where `standards_repository` is not set, the skill has no policy to read and merges a Dependabot pull request only after a review verdict of `merge`.

This analyzer runs only from this repository: `lint:dependabot-policy` checks `standards` itself in CI, and [`maintenance-audit-fleet`](../../.github/workflows/maintenance-audit-fleet.yml) checks the default branch of every active repository. No other repository runs it on a pull request.

Validate edits here with `npm run test:dependabot-policy` and `npm run lint:dependabot-policy`.

`dependabot-policy-core.mjs` provides the pure synchronous zero-dependency ESM policy and metadata helper core (consumable via ESM `import` or Node 24 CommonJS `require()`) distributed via the `dependabot-policy-runtime` component in `distribution/sync-manifest.yml` to `melodic-software/ci-workflows` and `melodic-software/claude-code-plugins`.

## The standard

Each `updates` entry in `.github/dependabot.yml` must:

- Schedule on `scheduleInterval` (`weekly`, or an ecosystem-specific entry in `scheduleIntervalByEcosystem`).
- Set `cooldown.default-days >= 7`, and `cooldown.semver-major-days >= 7` where the ecosystem supports it (security updates bypass cooldown natively per GitHub [options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)).
- Declare a `groups` block covering version updates.
- Keep `open-pull-requests-limit <= 5` (omitted uses GitHub's default of 5).
- For `github-actions`, follow `githubActionsContract` in [`policy.json`](policy.json): include the `"dependencies"` label (`github-actions-labels-missing`), list all canonical zero-cooldown `own` + `platform` vendor patterns in `cooldown.exclude` (`github-actions-cooldown-exclude-incomplete`), and group `platform` and `ecosystem` `minor`/`patch` updates before a trailing catch-all `"*"` group (`github-actions-groups-incomplete`).

Each `autoMerge.reviewOnly` entry of the repository that `--repository` names must be in a directory that an `updates` entry covers (`review-only-directory-unused`).

Action pinning rules follow [ADR-0010](../../docs/adr/0010-let-our-own-and-official-vendor-actions-float-and-pin-the-rest.md) (enforced by [zizmor `unpinned-uses`](../zizmor/README.md)). Repos onboarded to `.github/workflows/actions.lock` ([workflow authoring standard](../../standards/engineering/github-actions-workflows.md)) receive native lockfile SHA bumps in Dependabot `github-actions` PRs.

### Cooldown by change class

`cooldownDays` in [`policy.json`](policy.json) sets version-update soak per class (`own` = `melodic-software/*`, `patch`/`minor`, `major`). `cooldownMinimumDays` must equal `cooldownDays.patch` and is enforced on `default-days` and `semver-*-days`. A missing `semver-major-days` is a finding (`cooldown-major-days-missing`) on ecosystems that support it. On the others, which GitHub's [cooldown table](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference#cooldown-) marks "Not supported" (`github-actions`, `docker`, `terraform` and more, listed in [`dependabot-policy.mjs`](dependabot-policy.mjs)), every `semver-*-days` key is rejected (`cooldown-semver-days-unsupported`, not waivable); set `default-days` only there.

The 7 days are for updates that merge without a person. [zizmor](https://docs.zizmor.sh/audits/#dependabot-cooldown) recommends seven days, and [Datadog Security Labs](https://securitylabs.datadoghq.com/articles/dependency-cooldowns/) calls one week the commonly recommended guidance. GitHub's [default is 3 days](https://github.blog/security/supply-chain-security/the-case-for-a-cooldown-why-dependabot-now-waits-before-issuing-version-updates/), and Renovate [advises 14](https://docs.renovatebot.com/upgrade-best-practices/) before automerging third-party dependencies. Choosing 7 over 14 is judgment.

### Fast track

`fastTrack` exempts specific updates from cooldown soak (repos list them in `cooldown.exclude`), while keeping all merge-tier rules, `CI Status`, and `reviewOnly` gates intact:

- `github-actions`: `anthropics/*`
- `own`: `melodic-software/*` in any ecosystem

Tools Dependabot cannot update (CLIs, `gh` extensions, WinGet and mise packages) move through `ci-workflows` `bump-versions`. There the fast track is every CLI or app its official vendor publishes: GitHub (`gh`, `github/*` extensions), Microsoft (Azure CLI, PowerShell, VS Code, WSL and other Microsoft-published WinGet packages), Docker (Docker Desktop), Anthropic and OpenAI. A consumer gives each such tool a 1-day cooldown in its bump policy, and the bump merges automatically once the AI review lanes and `CI Status` pass. Verification stays mandatory: the bump checks the release's published checksum, signature or attestation, and a failed check, a changed installer manifest, or a missing attestation the pinned release carried holds the pull request for review. Every other tool keeps its cooldown class (7 days by default, unless its bump policy sets its own `cooldownDays`); only a GitHub-reviewed global security advisory covering the pinned version skips the cooldown, never an unreviewed or repository-only advisory.

## Merge tiers for Dependabot pull requests

Every Dependabot PR is routed automatically across four semantic `trustTiers` in [`policy.json`](policy.json) (`schemaVersion: 3`):

- **`own`** (`cooldownDays: 0`, `autoMergeUpdates: ["patch", "minor", "zero-minor"]`, `majorGate: "ai-review"`, `skipAiReview: true`): first-party `melodic-software/*`, `@melodic-software/*`, and `Melodic.*`.
- **`platform`** (`cooldownDays: 0`, `autoMergeUpdates: ["patch", "minor"]`, `nonMajorGate: "ai-review"`, `majorGate: "ai-review"`, `skipAiReview: true`): GitHub, Microsoft/Azure (including `dotnet-sdk: ["*"]`, `mcr.microsoft.com/*`, `@playwright/*`, `playwright`, `typescript`, `@types/*`, `onnxruntime`, `pyright`), Anthropic, Google, OpenAI, React, and official OS/runtime container images (`ubuntu`, `debian`, `node`, `python`, `golang`).
- **`ecosystem`** (`autoMergeUpdates: ["patch", "minor"]`, `nonMajorGate: "ai-review"`, `majorGate: "ai-review"`, `skipAiReview: true`): major infrastructure, toolchain, and foundation packages across `github-actions`, `npm`, `nuget`, `pip`, `uv`, and `gomod`.
- **`community`** (`autoMergeUpdates: []`, `nonMajorGate: "ai-review"`, `majorGate: "ai-review"`, `skipAiReview: false`): default fallback tier for every dependency outside `own`, `platform`, and `ecosystem`.

A tier's `cooldownDays: 0` lets `cooldown.exclude` list its patterns. A tier without it takes the [change-class soak](#cooldown-by-change-class). The merge gates read no release age: the wait is what `dependabot.yml` sets.

Auto-merge applies across all eight `autoMerge.ecosystems` (`github-actions`, `npm`, `pip`, `uv`, `nuget`, `dotnet-sdk`, `gomod`, `docker`):

- **Direct auto-merge (skip AI review):** Every updated dependency matches `own`, `platform`, or `ecosystem`, every update is in that tier's `autoMergeUpdates` (`patch` or `minor`, and `zero-minor`, a minor update below 1.0, only for `own`), none is listed in `autoMerge.reviewOnly`, `CI Status` passes, and `updated-dependencies` metadata matches the PR title/group list.
- **AI-reviewed auto-merge:** Any major update, any `zero-minor` update outside `own` ([SemVer](https://semver.org/#spec-item-4): below 1.0, "Anything MAY change at any time"), any `community` dependency, or any security-critical dependency that `autoMerge.reviewOnly` in [`policy.json`](policy.json) lists with its reason. An AI review [starts by itself](../pr-review/README.md#dependabot-updates) where that is switched on. The merge gate then reads the finished review run and its review file: both reviews must be a pass without a finding that a reviewer gave in that run for the newest commit, and `CI Status` must pass. A verdict comment (`merge`, `fix`, `close`, or `escalate`; security updates are never closed) can stop the merge but never release it. Merging a `reviewOnly` entry requires citing its threat-model `control` and what was verified against it. Prefer replacing review-tier community actions with vendor actions or `gh`/script steps.
- **Agent-session fallback and human-only stops:** When [no automatic review ran](../pr-review/README.md#dependabot-updates) or an automatic review reported a finding, an agent session reviews the update and decides, citing the threat-model `control` verified for any `reviewOnly` package. Only a real HIGH or CRITICAL security finding, or a package update in a repository that sets `package-auto-merge: false` (such as a deploy repository), waits for a person to merge.

`CI Status` is only as good as the tests of the repository: in [a study of 262 Java projects](https://arxiv.org/abs/2109.11921), tests found on average 47% of the faults planted in direct dependencies.

### Who merges

- **Most repositories:** [`pr-automerge-dependabot-fleet.yml`](../../.github/workflows/pr-automerge-dependabot-fleet.yml) here merges or queues what passes, once an hour, with a GitHub App token ([which repositories, and how to hold an update](../../distribution/README.md#dependabot-merges)). `GITHUB_TOKEN` cannot add a pull request to a merge queue ([Dependabot automation docs](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/automating-dependabot-with-github-actions)), and [a `merge_group` event it causes starts no workflow run](https://docs.github.com/en/actions/concepts/security/github_token).
- **`claude-code-plugins`:** its own `on-pull-request-merge.yml`, where review-tier pull requests wait for the Review Pull Request verdict.
- **`ci-workflows`:** its own `pr-automerge-dependabot-queue.yml`.
- **`azure-iac` and `standards`:** a caller of `ci-workflows` `pr-automerge-dependabot.yml@main`, which arms GitHub auto-merge, or squash-merges directly when the pull request is already in clean status (`package-auto-merge: false` turns package updates off).

All of them read `trustTiers` from `policy.json`. [`automerge-lockstep.mjs`](automerge-lockstep.mjs) verifies that `pr-automerge-dependabot.yml` carries a `runner-policy` contract and delegates to that policy instead of hardcoding a drifting `publisher-allowlist` default.

## What it checks

- **File-level:** `dependabot-config-missing`, `unsupported-version` (not `version: 2`), `updates-missing`.
- **Per entry (`<package-ecosystem>:<directory>`):** `schedule-not-standard`, `cooldown-below-minimum`, `cooldown-soak-bypassed` (match-all `exclude: "*"` or `include` defeating soak), `cooldown-major-below-major-class`, `cooldown-major-days-missing`, `cooldown-exclude-outside-fast-track`, `cooldown-semver-days-unsupported` (`semver-major-days`/`semver-minor-days`/`semver-patch-days` on an ecosystem without SemVer support, such as `github-actions`), `groups-missing`, `pr-limit-too-high`, `pr-limit-disables-updates` (`0`), `ignore-disables-updates` (`dependency-name: "*"` without narrowing), `malformed-update-entry`, `incomplete-update-entry`.

## Exceptions

Optional `.github/dependabot-policy.json` (`schemaVersion: 1`, keyed by `<ecosystem>:<directory>` with required `reason`, `justification`, and `waives`):

- `tracks-upstream-release`: may waive `schedule`, `cooldown`.
- `single-tool-ecosystem`: may waive `groups`.
- `open-pull-requests-limit` is not waivable. Unknown keys/reasons/waivers fail schema validation; unused or already-satisfied exceptions fail as `exception-inventory-drift`.

## Security updates on sync-managed materializations

Dependabot security-update jobs against sync-managed paths (e.g., `.github/standards/<component>/package-lock.json`) fail downstream because managed paths are owned here. Absorb fixes upstream in `standards` so `standards-sync` distributes the bump; escalate if no upstream bump or sync PR is progressing (tracking: [standards#256](https://github.com/melodic-software/standards/issues/256)).
