# Dependabot policy

Read-only enforceable contract for `.github/dependabot.yml`, checking batching (`groups`), release soak (`cooldown`), cadence (`schedule`), and open-PR caps (`open-pull-requests-limit`) against [`policy.json`](policy.json) ([`policy.schema.json`](policy.schema.json), [`dependabot-policy.schema.json`](dependabot-policy.schema.json)). See [`THREAT-MODEL.md`](THREAT-MODEL.md) for security boundaries and residual risks.

```sh
node components/dependabot-policy/dependabot-policy.mjs --root .
```

## Readers

Not synced downstream: every consumer reads `components/dependabot-policy/policy.json` from `standards@main` (when `docs/conventions/source-control.yaml` sets `standards_repository: melodic-software/standards`) and fails closed if unreadable:

- `ci-workflows` `pr-automerge-dependabot.yml`: reads allowlist, `fastTrack`, `autoMerge.ecosystems`, and `autoMerge.reviewOnly`.
- `ci-workflows` `bump-versions`: reads default `cooldownDays` when `.github/version-bump/policy.yaml` sets none.
- `ci-workflows` `check-dependabot-policy`: runs this analyzer in consumer CI.
- `claude-code-plugins` `pr-merge` / `pr-unblock` lanes: route `autoMerge.reviewOnly` dependencies to AI review (failing closed to `review` with `dependabot-policy-unreadable` if unreadable).

Delete any legacy synced `.github/standards/dependabot-policy/policy.json` in consumer repos. Validate edits here with `npm run test:dependabot-policy` and `npm run lint:dependabot-policy`.

## The standard

Each `updates` entry in `.github/dependabot.yml` must:

- Schedule on `scheduleInterval` (`weekly`, or an ecosystem-specific entry in `scheduleIntervalByEcosystem`).
- Set `cooldown.default-days >= 3` (security updates bypass cooldown natively per GitHub [options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)).
- Declare a `groups` block covering version updates.
- Keep `open-pull-requests-limit <= 5` (omitted uses GitHub's default of 5).

Under [zizmor `unpinned-uses`](../zizmor/README.md), first-party/official-vendor actions float on major tags while third-party actions pin full 40-hex SHAs. Repos onboarded to `.github/workflows/actions.lock` ([workflow authoring standard](../../standards/engineering/github-actions-workflows.md)) receive native lockfile SHA bumps in Dependabot `github-actions` PRs; private repos granting a major-tagged credential action in `.github/runner-policy.json` ([runner-policy](../runner-policy/README.md)) may add it to `autoMerge.reviewOnly`.

### Cooldown by change class

`cooldownDays` in [`policy.json`](policy.json) sets version-update soak per class (`own` = `melodic-software/*`, `patch`/`minor`, `major`). `cooldownMinimumDays` must equal `cooldownDays.patch` and is enforced on `default-days` and `semver-*-days`.

### Fast track

`fastTrack` exempts specific updates from cooldown soak (repos list them in `cooldown.exclude`), while keeping all merge-tier rules, `CI Status`, and `reviewOnly` gates intact:

- `npm`: `@anthropic-ai/claude-code`
- `github-actions`: `anthropics/*`
- `own`: `melodic-software/*` in any ecosystem

## Merge tiers for Dependabot pull requests

Every Dependabot PR is handled automatically in one of two tiers (data in `policy.json#autoMerge`):

- **Auto tier:** Every update is non-major (major unchanged; below 1.0 minor unchanged too, except `fastTrack.own` which treats below-1.0 minor bumps as non-major), belongs to `autoMerge.ecosystems` (`github-actions`, `npm`, `pip`, `uv`, `nuget`), is not listed in `autoMerge.reviewOnly`, has passing `CI Status`, and has `updated-dependencies` metadata matching the PR title/group list. `github-actions` updates must additionally match a `tier: auto` publisher in `autoMerge.publishers` (`actions/*`, `github/*`, `anthropics/*`) or a `fastTrack` `github-actions`/`own` entry. Merges without AI review once `CI Status` passes.
- **Review tier:** Everything else (majors, unlisted/`tier: review` action publishers, `autoMerge.reviewOnly` security-critical dependencies, red `CI Status`, or unreadable metadata). An AI review lane records a head-bound verdict (`merge`, `fix`, `close`, or `escalate`; security updates are never closed). Merging a `reviewOnly` entry requires citing its threat-model `control` and what was verified against it. Prefer replacing review-tier community actions with vendor actions or `gh`/script steps.

### Who merges

- **Repos with a merge queue:** Merge via the `pr-merge` lane using a GitHub App token (`GITHUB_TOKEN` cannot enqueue PRs per GitHub [Dependabot automation docs](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/automating-dependabot-with-github-actions)); `pr-unblock` writes review verdicts.
- **Repos without a merge queue:** `ci-workflows` `pr-automerge-dependabot.yml@main` arms GitHub auto-merge on auto-tier PRs (`package-auto-merge: false` disables package auto-merge). [`automerge-lockstep.mjs`](automerge-lockstep.mjs) verifies its `publisher-allowlist` default stays in lockstep with `policy.json#autoMerge.publishers`.

## What it checks

- **File-level:** `dependabot-config-missing`, `unsupported-version` (not `version: 2`), `updates-missing`.
- **Per entry (`<package-ecosystem>:<directory>`):** `schedule-not-standard`, `cooldown-below-minimum`, `cooldown-soak-bypassed` (match-all `exclude: "*"` or `include` defeating soak), `groups-missing`, `pr-limit-too-high`, `pr-limit-disables-updates` (`0`), `ignore-disables-updates` (`dependency-name: "*"` without narrowing), `malformed-update-entry`, `incomplete-update-entry`.

## Exceptions

Optional `.github/dependabot-policy.json` (`schemaVersion: 1`, keyed by `<ecosystem>:<directory>` with required `reason`, `justification`, and `waives`):

- `tracks-upstream-release`: may waive `schedule`, `cooldown`.
- `single-tool-ecosystem`: may waive `groups`.
- `open-pull-requests-limit` is not waivable. Unknown keys/reasons/waivers fail schema validation; unused or already-satisfied exceptions fail as `exception-inventory-drift`.

## Security updates on sync-managed materializations

Dependabot security-update jobs against sync-managed paths (e.g., `.github/standards/<component>/package-lock.json`) fail downstream because managed paths are owned here. Absorb fixes upstream in `standards` so `standards-sync` distributes the bump; escalate if no upstream bump or sync PR is progressing (tracking: [standards#256](https://github.com/melodic-software/standards/issues/256)).
