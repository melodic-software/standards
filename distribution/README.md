# Exact materialization

Owns standards files that must physically exist in downstream repositories rather than being consumed via packages, native `extends`, or platform controls.

- [`sync-manifest.yml`](sync-manifest.yml): desired-state manifest ([schema](sync-manifest.schema.json), validated independently by `yq` + `validate-sync-manifest.mjs` and the Node `yaml` engine in [`sync-manifest.mjs`](sync-manifest.mjs) via [`sync-manifest.sh`](sync-manifest.sh)).
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.
- [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md): why no credential is needed while `standards` is public and republication limits.
- [Governance process](governance-process.md) covers cross-doc reconciliation and retirement of review criteria.
- [`ESCAPE-HATCHES.md`](ESCAPE-HATCHES.md): consumer-facing index of opt-outs and target filters.

## Ownership model

Each component maps fixed source files to default destinations (one owner per destination; `validate` rejects collisions and nesting). Targets may set `dest-overrides.<component>.<source>` for repo-specific paths and `automerge: false` (default `true`) to opt out of sync PR auto-merge. See [`GLOSSARY.md`](../GLOSSARY.md) and [`sync-manifest.schema.json`](sync-manifest.schema.json) for `managed` and `locally-owned` semantics and schema types.

- A component with `every-target: true` goes to every target, a new one included. No target lists it in `managed`. A target does without it only through `locally-owned` with a reason.
- Managed copies are byte- and mode-exact with no templates, transforms, or apply-time merges; per-target differences require separate source files.
- Root files in `standards` (`README.md`, `REVIEW.md`) carry no manifest ownership labels because `standards` is the canonical source; review lanes read root `REVIEW.md` from `main`.
- Native adoption remains authoritative for package/`extends` refs, `github-iac` governance, live GitHub App access, and consumer workflow callers—except the synced thin-caller families ([lychee-online](../components/lychee-online/README.md), [security-scan](../components/security-scan/README.md), [delete-evidence](../components/delete-evidence/README.md), [pr-check-contract](../components/pr-check-contract/README.md), [pr-review](#pr-review-caller-components), [pr-unblock](../components/pr-unblock/README.md), [ad-hoc-agent](../components/ad-hoc-agent/README.md), [command-label](../components/command-label/README.md), [issue-triage](../components/issue-triage/README.md), [red-main-recovery](../components/red-main-recovery/README.md), [telemetry-schedule](../components/telemetry-schedule/README.md)).

## When a repository is synced

[`maintenance-sync-standards.yml`](../.github/workflows/maintenance-sync-standards.yml) picks the targets with [`compute-sync-targets.mjs`](compute-sync-targets.mjs):

| Start | Targets |
| --- | --- |
| Every night, 06:17 UTC | Public targets with outdated managed files or a root [`shared-files.json`](../components/shared-files/README.md#commands). Private targets too, unless they are paused. |
| Manual start | The repositories named in `targets`, private ones included, or all of them when it is empty. |

`PRIVATE_TARGETS_PAUSED` in the workflow pauses the private targets, because a pull request there uses paid Actions minutes. It is on while `WORKFLOWS_DISABLED` pauses the workflows of private repositories. Set it to `"false"` when they run again.

A merge to `main` here starts no sync, so a shared change reaches the other repositories up to a day later, in one sync pull request each. When a change cannot wait, start the sync by hand:

```sh
gh workflow run maintenance-sync-standards.yml -R melodic-software/standards -f dry-run=false -f targets=melodic-software/ci-workflows
```

`targets` takes a comma-separated list. Without `dry-run=false` the run only prints its plan.

The nightly run skips a public target while its open sync pull request has the current files and the newest run of any workflow on it has failed or was cancelled, and syncs the others. A fix that changes a managed file reaches a skipped target the next night. After a fix in a file that `shared-files.json` fetches, or in the target itself, start the sync by hand. After a fix in a `ci-workflows` action or workflow, [re-run all jobs](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#behavior-of-reusable-workflows-when-re-running-jobs) of the failed workflow once `v1` has moved. A target is private when the [private repository inventory](../components/lychee/README.md#defaults-extensions-and-overrides) in `lychee.toml` lists it.

Every hour, [`pr-automerge-dependabot-fleet.yml`](../.github/workflows/pr-automerge-dependabot-fleet.yml) keeps one issue here for each public target whose sync pull request has such a run, or is open for more than a day with auto-merge off (unless the target sets `automerge: false`). The issue names and links the failed checks and says how to tell whether the repair belongs here or in the target. A new failed run adds a comment. The issue closes once the pull request passes and can merge, or is gone.

The nightly run checks the tree of a public target or its open sync pull request. During sync, only a root `shared-files.json` gets commit updates, in the same pull request as managed files. Every sync that writes waits in one queue, and [`queue: max`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) keeps a newer one from cancelling it. A manual start waits its turn too. If a public sync fails, rerun it or start the workflow by hand.

## Lifecycle

| Change | Required order |
| --- | --- |
| Adopt | Only a file that [ADR 0012](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md) lets us copy: add it to `managed`, merge upstream, review generated sync PR. |
| Update | Edit canonical source; sync proposes the delta. |
| Customize / Opt out | Move `managed` -> `locally-owned` upstream first, or add the `locally-owned` entry when the component has `every-target: true` ([ESCAPE-HATCHES.md](ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)); existing file stays intact. |
| Re-adopt | Move `locally-owned` -> `managed`, or delete the `locally-owned` entry when the component has `every-target: true`; sync restores canonical payload. |
| Retire | Point every reader in the target at the original and merge that first. Then remove the component from the target, or from the manifest, and run `node distribution/dest-paths.mjs write`. The next sync pull request deletes the copy. |
| Hand over the original | The target keeps the file as its own. Make the component `locally-owned` there and run `node distribution/dest-paths.mjs write`, then remove the component and run it again. Without the first run the sync deletes the file. |
| Relocate | Change the destination and run `node distribution/dest-paths.mjs write`. The next sync pull request writes the new path and deletes the old one. |
| Reconcile | Periodic drift check confirms canonical minimum content in diverged `locally-owned` files without auto-overwriting. |

`dest-paths.mjs write` records under `retired` in [`dest-paths.json`](dest-paths.json) every path that a target no longer gets, with each version of the file that was ever here. `apply` deletes a retired path only while its content is one of those versions, so a file that the repository changed or never got from here stays. The sync pull request and the summary of the sync run list each such file until its repository deletes it or its component is `locally-owned`. A `locally-owned` component is never retired. The entries can stay for good: once the copy is gone they do nothing.

If a reader was missed, the target's required checks fail on the sync pull request and the copy stays on its default branch. Point the reader at the original, or put the component back. A reader that no check runs, such as an editor, is not caught, so look for it before you retire the file.

A repository that leaves the manifest as a whole gets no sync pull request. Remove its copies by hand.

## Commands

Every command validates the full manifest first (`apply` reconciles bytes and mode and deletes unchanged retired copies; it never commits, pushes, or merges). Run `distribution/sync-manifest.sh --help` for subcommands and flags.

## Adopting a new repository

1. Separate shared policy from repo-specific policy; add to `sync-manifest.yml` only [files that may be copied](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md) (`locally-owned` only for deliberate exceptions). The target gets every component with `every-target: true` without an entry. For a private repository, first do what the [rollout contract](#wave-1-private-repository-cloud-automation-rollout-contract) requires, or keep the callers out with a `locally-owned` reason.
2. Add native packages, workflow callers, permissions, and the `CI Status` gateway in the consumer repo. Set `"conventions": { "standardsRepository": "melodic-software/standards" }` in its `automation.json` as the canonical config home, and keep legacy `standards_repository: melodic-software/standards` in `docs/conventions/source-control.yaml` during migration until [`managed-files-guard`](../components/managed-files-guard/README.md) retires the YAML link check.
3. Check that the organization sync GitHub App can reach the target. It has access to all repositories of the organization. Every real sync attests the App's full paginated installation set against the unfiltered manifest before minting per-target tokens—a target that the App cannot reach fails its own job, and an active repository that is no target gives a warning. An archived one gives none. A trust root (`azure-iac`) that is no target, or a repository set that changes during the check, fails the whole run. Never hand-copy managed bytes around a failed access check.
4. Review the generated materialization PR, verify CI, then enable required checks in `github-iac`.

## Non-synced and handoff consumers

- **Workflow contracts:** Not synced. `run-checks.yml@v1` runs `components/workflow-contracts/` from `standards@main` ([`components/workflow-contracts/README.md`](../components/workflow-contracts/README.md)). Verify repo visibility triggers in [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md#review-triggers).
- **Go analysis:** Repositories without `.golangci.yml` read this repo's root `.golangci.yml` at run time ([`go.org.yaml`](../docs/conventions/ecosystems/go.org.yaml)); `go-analysis` still syncs a copy to `dotfiles`.
- **Managed-files guard:** Runs inline in `run-checks.yml@v1` and gates `CI Status` ([`components/managed-files-guard/README.md`](../components/managed-files-guard/README.md)).

## Dependabot merges

[Which repositories the fleet covers](select-dependabot-fleet.sh) · [Schedule and local merge exceptions](../.github/workflows/pr-automerge-dependabot-fleet.yml) · [Dependabot policy](../components/dependabot-policy/README.md) · [What the central job may merge](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0013-require-verified-review-proof-and-scoped-paths-for-fleet-automerge.md)

The fleet merges in this repository and in every public repository that receives shared files, by decision of the owner. GitHub says which repositories are public. To cover the private ones too, set `INCLUDE_PRIVATE_REPOSITORIES` in the workflow to `"true"`. A repository that must not join gets a reason in `LOCAL_MERGE_AUTHORITIES`.

To hold a pull request, mark it as a draft or add `needs-human` or `do-not-merge`. If it is queued, remove it from the queue first: GitHub also merges a queued draft. A request to wait in the description has no effect. To stop all central merges, disable the fleet workflow. That also stops the hourly report on sync pull requests that cannot merge, so check those by hand.

## pr-review caller components

`pr-review-caller` installs `.github/workflows/on-pull-request-review.yml`, which also reports the review as a commit status that a ruleset can require. See the [PR review caller contract](../components/pr-review/README.md#contract) for trigger resolution.

## delete-evidence callers

A [`delete-evidence` caller](../components/delete-evidence/README.md) deletes the evidence of closed pull requests every day. This command shows whether a repository holds evidence:

```sh
gh api --paginate "repos/melodic-software/<repository>/actions/artifacts?per_page=100" --jq '.artifacts[].name | select(test("^pr-[0-9]+-evidence"))'
```

To give a repository a caller:

1. Add it with a free minute to `DELETE_EVIDENCE_START_MINUTES` in [`render-workflow-callers.mjs`](render-workflow-callers.mjs) and run `node distribution/render-workflow-callers.mjs write`.
2. In [`sync-manifest.yml`](sync-manifest.yml), add the component `delete-evidence-<repository>`, list it under `managed` of the repository, and map its file to `.github/workflows/maintenance-delete-evidence.yml` in `dest-overrides`.
3. Stage the changes and run `node distribution/dest-paths.mjs write`.

## Wave 1 private repository cloud automation rollout contract

Before enrolling private repositories into autonomous cloud automation callers (`issue-triage-caller`, `command-label-caller`, `work-implement-caller`, `ad-hoc-agent-caller`), pin conservative CONWIP in `automation.json` (`workAdmission.wipLimit: 1` or `2`; on older `ci-workflows` schema pins before the `wipLimit` cutover, `workAdmission.highWater`) and apply repository-specific gardening `excludePaths` so automated runs never rewrite high-trust host configs, secrets templates, or creative/primary corpora:

| Private repository | CONWIP `workAdmission.wipLimit` | Required `excludePaths` | Branch-write note |
| --- | --- | --- | --- |
| `azure-iac` | `1` | `docs/**`, `eng/**`, `**/packages.lock.json`, `**/package-lock.json` | Security-hold `src/lanes-token-broker/**` |
| `github-iac` | `1` | `docs/history/**`, `.github/governance-verify/manifest/**`, `**/packages.lock.json`, `package-lock.json` | Governed ruleset/IaC path |
| `dotfiles` | `1` | `private_dot_ssh/**`, `dot_claude/**`, `dot_gemini/**`, `dot_config/**`, `dot_docker/**`, `dot_nuget/**`, `dot_playwright/**`, `.chezmoidata/**`, `AppData/**`, `Documents/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); full pipeline enabled (`work-implement`, bounded `pr-unblock`) |
| `provisioning` | `1` | `hosts/**`, `tailscale/**`, `cloudflare/**`, `data/**`, `runbooks/**`, `jobs/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); `ad-hoc` + bounded `pr-unblock` enabled |
| `songwriting` | `1` | `songs/**`, `library/**`, `practice/**`, `research/**` | Keep gardening off creative prose; scope strictly to `templates/**` / `tests/**` |
| `knowledge-corpus` | `1` | `sources/**`, `courses/**`, `docs/**` | Keep `/no-prose` and de-slop off imported corpus |
| `asset-library` | `0` (no work implementation) | `assets/*/versions/**` | Only the ad hoc agent, started by hand; stored versions never change |
| `control-hub` | `0` (disabled) | `repos/**`, `docs/**` | Discovery, read-only `ad-hoc-agent` and auto-fix of pull requests; hub issues are worked by hand (no work implementation) |
| `game-studio` | `0` (no work implementation) | `docs/**` | Ad-hoc agents, `explore`/`research` labels, AI review and auto-fix are on; keep `work-implement` off until a first run passes |
