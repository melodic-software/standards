# Exact materialization

Owns standards files that must physically exist in downstream repositories rather than being consumed via packages, native `extends`, or platform controls.

- [`sync-manifest.yml`](sync-manifest.yml): desired-state manifest ([schema](sync-manifest.schema.json), validated independently by `yq` + `validate-sync-manifest.mjs` and the Node `yaml` engine in [`sync-manifest.mjs`](sync-manifest.mjs) via [`sync-manifest.sh`](sync-manifest.sh)).
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.
- [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md): why no credential is needed while `standards` is public and republication limits.
- [Governance process](governance-process.md) covers cross-doc reconciliation and retirement of review criteria.
- [`ESCAPE-HATCHES.md`](ESCAPE-HATCHES.md): consumer-facing index of opt-outs and target filters.

## Ownership model

Each component maps fixed source files to default destinations (one owner per destination; `validate` rejects collisions and nesting). Targets may set `dest-overrides.<component>.<source>` for repo-specific paths (e.g., chezmoi `dot_` names or action-local paths) and `automerge: false` (default `true`) to opt out of sync PR auto-merge.

- `managed`: byte-exact and mode-exact copy from this repo. No templates, transforms, or apply-time merges; per-target differences require separate source files (e.g., `components/lychee-online/targets/<repo>.yml`).
- `locally-owned`: deliberate repo-specific implementation or opt-out; untouched by sync. Its `reason` says why.
- Omitted: irrelevant or unclassified.

Read from the manifest which repository receives or owns a component.

Root files in `standards` (`README.md`, `REVIEW.md`) carry no ownership labels here because `standards` is the canonical source. Review lanes read root `REVIEW.md` from `main`.

Native adoption remains authoritative for package/`extends` refs, `github-iac` governance, live GitHub App access, and consumer workflow callers—except the synced thin-caller families ([online link-check](#online-link-check-caller-components), [codeql-scan](#codeql-scan-caller-component), [security-scan](#security-scan-caller-component), [pr-check-contract](#pr-check-contract-caller-component), [pr-review](#pr-review-caller-components), [pr-unblock](#pr-unblock-caller-component), [red-main-recovery](../components/red-main-recovery/README.md), [telemetry-schedule](../components/telemetry-schedule/README.md)).

## When a repository is synced

[`maintenance-sync-standards.yml`](../.github/workflows/maintenance-sync-standards.yml) picks the targets with [`compute-sync-targets.mjs`](compute-sync-targets.mjs):

| Start | Targets |
| --- | --- |
| Every night, 06:17 UTC | Public targets with outdated managed files or a root [`shared-files.json`](../components/shared-files/README.md#commands). On Mondays, every public target. Private targets too, unless they are paused. |
| Manual start | The repositories named in `targets`, private ones included, or all of them when it is empty. |

`PRIVATE_TARGETS_PAUSED` in the workflow pauses the private targets, because a pull request there uses paid Actions minutes. It is on while `WORKFLOWS_DISABLED` pauses the workflows of private repositories. Set it to `"false"` when they run again.

A merge to `main` here starts no sync, so a shared change reaches the other repositories up to a day later, in one sync pull request each. When a change cannot wait, start the sync by hand:

```sh
gh workflow run maintenance-sync-standards.yml -R melodic-software/standards -f dry-run=false -f targets=melodic-software/ci-workflows
```

`targets` takes a comma-separated list. Without `dry-run=false` the run only prints its plan.

The nightly run skips a public target while its open sync pull request has the current files and the newest run of any workflow on it has failed or was cancelled, and syncs the others. It opens one issue here for each skipped target, with the way to fix it, and closes the issue once the pull request passes. A fix that changes a synced file reaches a skipped target the next night. A fix in an action reaches it on Monday, because that run skips no target. A manual start brings either sooner. A target is private when the [private repository inventory](../components/lychee/README.md#defaults-extensions-and-overrides) in `lychee.toml` lists it.

The nightly run checks the tree of a public target or its open sync pull request. During sync, only a root `shared-files.json` gets commit updates, in the same pull request as managed files. Every sync that writes waits in one queue, and [`queue: max`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) keeps a newer one from cancelling it. A manual start waits its turn too. If a public sync fails, rerun it or start the workflow by hand.

A sync that changes a file also moves the target's `actions.lock` to the current `ci-workflows` and official action commits. The Monday run does that for every target, also when no synced file changed. For an urgent action fix, start the workflow by hand with `advance-own` on and `dry-run` off; [`apply-sync-components`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/apply-sync-components) reads that input from the start event.

## Lifecycle

| Change | Required order |
| --- | --- |
| Adopt | Only a file that [ADR 0012](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md#files-that-may-be-copied) lets us copy: add it to `managed`, merge upstream, review generated sync PR. |
| Update | Edit canonical source; sync proposes the delta. |
| Customize / Opt out | Move `managed` -> `locally-owned` upstream first ([ESCAPE-HATCHES.md](ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)); existing file stays intact. |
| Re-adopt | Move `locally-owned` -> `managed`; sync restores canonical payload. |
| Retire | Point every reader in the target at the original and merge that first. Then remove the component from the target, or from the manifest, and run `node distribution/dest-paths.mjs write`. The next sync pull request deletes the copy. |
| Relocate | Change the destination and run `node distribution/dest-paths.mjs write`. The next sync pull request writes the new path and deletes the old one. |
| Reconcile | Periodic drift check confirms canonical minimum content in diverged `locally-owned` files without auto-overwriting. |

`dest-paths.mjs write` records under `retired` in [`dest-paths.json`](dest-paths.json) every path that a target no longer gets, with each version of the file that was ever here. `apply` deletes a retired path only while its content is one of those versions, so a file that the repository changed or never got from here stays. A `locally-owned` component is never retired. The entries can stay for good: once the copy is gone they do nothing.

If a reader was missed, the target's required checks fail on the sync pull request and the copy stays on its default branch. Point the reader at the original, or put the component back. A reader that no check runs, such as an editor, is not caught, so look for it before you retire the file.

A repository that leaves the manifest as a whole gets no sync pull request. Remove its copies by hand.

## Commands

All commands validate the full manifest before running:

```sh
distribution/sync-manifest.sh validate --source-root . --manifest distribution/sync-manifest.yml
distribution/sync-manifest.sh plan --source-root . --manifest distribution/sync-manifest.yml --targets melodic-software/ci-workflows
```

`matrix` emits JSON for the reusable sync workflow; single-target commands (`mappings`, `dest-paths`, `retired-paths`, `apply`, `update-shared-files`) take `--target OWNER/REPO` (the last two also take `--target-root DIR`; `apply` reconciles bytes + mode, never commits/pushes/merges).

## Adopting a new repository

1. Separate shared policy from repo-specific policy; add to `sync-manifest.yml` only [files that may be copied](../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md#files-that-may-be-copied) (`locally-owned` only for deliberate exceptions).
2. Add native packages, workflow callers, permissions, and the `CI Status` gateway in the consumer repo. Set `"conventions": { "standardsRepository": "melodic-software/standards" }` in its `automation.json` as the canonical config home, and keep legacy `standards_repository: melodic-software/standards` in `docs/conventions/source-control.yaml` during migration until [`managed-files-guard`](../components/managed-files-guard/README.md) retires the YAML link check.
3. Check that the organization sync GitHub App can reach the target. It has access to all repositories of the organization. Every real sync attests the App's full paginated installation set against the unfiltered manifest before minting per-target tokens—a target that the App cannot reach fails its own job, and an active repository that is no target gives a warning. An archived one gives none. A trust root (`azure-iac`) that is no target, or a repository set that changes during the check, fails the whole run. Never hand-copy managed bytes around a failed access check.
4. Review the generated materialization PR, verify CI, then enable required checks in `github-iac`.

## Non-synced and handoff consumers

- **Runner policy:** Not synced. `run-checks.yml@v1` runs `components/runner-policy/` from `standards@main` next to zizmor, and some repositories also run it in a step of their own. The contracts of the shared workflows live in [`components/runner-policy/README.md`](../components/runner-policy/README.md). Verify repo visibility triggers in [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md#review-triggers).
- **Go analysis:** A repository without its own `.golangci.yml` uses the one of this repository, in CI from [`download-standards`](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/download-standards/action.yml) and locally as in [`go.org.yaml`](../docs/conventions/ecosystems/go.org.yaml). `go-analysis` still delivers a copy to `dotfiles`.

## managed-files-guard

Runs inline in `run-checks.yml@v1` and gates `CI Status`. Details live in [`components/managed-files-guard/README.md`](../components/managed-files-guard/README.md).

## Online link-check caller components

Per-target `lychee-online-<repo>` components under `components/lychee-online/targets/` materialize `.github/workflows/maintenance-check-links-online.yml` calling `ci-workflows`' `check-links-online.yml` reusable with layered `lychee.toml` ([layering](../components/lychee/README.md#defaults-extensions-and-overrides); unique per-target cron slots per [ownership model](#ownership-model)). Scheduled runs require org property `link-check-online: true`. Opt-in steps and cron slots live in [`components/lychee-online/README.md`](../components/lychee-online/README.md).

## codeql-scan caller component

`codeql-scan` (`.github/workflows/maintenance-scan-codeql.yml`, public targets) materializes a single config-driven thin caller for `ci-workflows`' `maintenance-scan-codeql.yml@v1`, which resolves `checks.codeql.languages` (or derives from `checks.languages`) from each target's default-branch `automation.json`. Details live in [`components/codeql-scan/README.md`](../components/codeql-scan/README.md).

## security-scan caller component

`security-scan-caller` (`.github/workflows/maintenance-scan-secrets-and-code.yml`, every private target) runs `ci-workflows`' `maintenance-scan-secrets-and-code.yml@v1` once a week. Details live in [`components/security-scan/README.md`](../components/security-scan/README.md).

## Dependabot merges

[Which repositories the fleet covers](select-dependabot-fleet.sh) · [Schedule and local merge exceptions](../.github/workflows/pr-automerge-dependabot-fleet.yml) · [Dependabot policy](../components/dependabot-policy/README.md) · [What the central job may merge](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0013-require-verified-review-proof-and-scoped-paths-for-fleet-automerge.md)

The fleet merges in this repository and in every repository that receives shared files, by decision of the owner. A repository that must not join gets a reason in `LOCAL_MERGE_AUTHORITIES`.

To hold a pull request, mark it as a draft or add `needs-human` or `do-not-merge`. If it is already queued, remove it from the queue too. A request to wait in the description has no effect. To stop all central merges, disable the fleet workflow.

## pr-check-contract caller component

`pr-check-contract-caller` materializes `.github/workflows/pr-check-contract.yml` calling `ci-workflows`' `check-pr-contract@main`, which reads `checks.prContract` from base-branch `automation.json`. `pr-check-contract-hosted-caller` is the same file on the `HOSTED_LIGHT` runner role for the trust roots, mapped to the same path via `dest-overrides`. Details live in [`components/pr-check-contract/README.md`](../components/pr-check-contract/README.md).

## pr-review caller components

`pr-review-caller` and `pr-review-version-bump-caller` both install `.github/workflows/on-pull-request-review.yml`. See the [PR review caller contract](../components/pr-review/README.md#contract) for trigger resolution.

The version-bump variant maps to the same destination via `dest-overrides` and adds a downstream call to `pr-automerge-version-bump.yml@v1` for `melodic-ai`.

## pr-unblock caller component

[Caller and prerequisites](../components/pr-unblock/README.md)

## ad-hoc-agent and stateful-verify opt-in caller components

- [`ad-hoc-agent-caller`](../components/ad-hoc-agent/README.md) materializes `.github/workflows/on-ad-hoc-agent.yml` calling `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@v1` (`actions.lock: []`) for operator/console dispatch. Details live in [`components/ad-hoc-agent/README.md`](../components/ad-hoc-agent/README.md).
- [`gardening-schedule-caller`](../components/gardening-schedule/README.md) installs `.github/workflows/on-gardening-schedule.yml` for weekday and manual runs on public repositories only. Private repositories use `ad-hoc-agent-caller` for manual runs.
- `preview-deploy-caller` (opt-in) materializes `.github/workflows/on-preview-deploy.yml` calling `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@v1` (`actions.lock: []`, `cloudflare-workers-assets`), triggered only on `workflow_dispatch` (`lifecycle` `ephemeral` | `persistent`, `project_name`, `build_dir`, `target_number` for Issue or PR, `preview_alias`) or same-repo pull requests carrying the `preview` label, with optional `PREVIEW_DEPLOY_TOKEN` and `PREVIEW_DEPLOY_ACCOUNT_ID` secrets that fail soft as `skipped-unconfigured` when absent. Details live in [`components/preview-deploy/README.md`](../components/preview-deploy/README.md).
- `stateful-verify-caller` materializes `.github/workflows/pr-verify-stateful.yml` calling `melodic-software/ci-workflows/.github/workflows/pr-verify-stateful.yml@v1` (`actions.lock: []`), running repo-declared `checks.statefulVerification` (`advisory` by default) and publishing optional fail-soft PR artifact previews on same-repo pull requests.

## Wave 1 private repository cloud automation rollout contract

Before enrolling private repositories into autonomous cloud automation callers (`issue-triage-caller`, `command-label-caller`, `work-admission-caller`, `work-implement-caller`, `ad-hoc-agent-caller`), pin conservative CONWIP (`highWater: 1` or `2`) and apply repository-specific gardening `excludePaths` so automated runs never rewrite high-trust host configs, secrets templates, or creative/primary corpora:

| Private repository | CONWIP `highWater` | Required `excludePaths` | Branch-write note |
| --- | --- | --- | --- |
| `azure-iac` | `1` | `docs/**`, `eng/**`, `**/packages.lock.json`, `**/package-lock.json` | Security-hold `src/lanes-token-broker/**` |
| `github-iac` | `1` | `docs/history/**`, `enterprise/**`, `.github/governance-verify/manifest/**`, `**/packages.lock.json`, `package-lock.json` | Governed ruleset/IaC path |
| `dotfiles` | `1` | `private_dot_ssh/**`, `dot_claude/**`, `dot_gemini/**`, `dot_config/**`, `dot_docker/**`, `dot_nuget/**`, `dot_playwright/**`, `.chezmoidata/**`, `AppData/**`, `Documents/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); full pipeline enabled (`work-admission`, `work-implement`, bounded `pr-unblock`) |
| `provisioning` | `1` | `hosts/**`, `tailscale/**`, `cloudflare/**`, `data/**`, `runbooks/**`, `jobs/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); `ad-hoc` + bounded `pr-unblock` enabled |
| `songwriting` | `1` | `songs/**`, `library/**`, `practice/**`, `research/**` | Keep gardening off creative prose; scope strictly to `templates/**` / `tests/**` |
| `knowledge-corpus` | `1` | `sources/**`, `courses/**`, `docs/**` | Keep `/no-prose` and de-slop off imported corpus |
| `control-hub` | `0` (disabled) | `repos/**`, `docs/**` | `AGENTS.md:20-21`: discovery, read-only `ad-hoc-agent` and auto-fix of pull requests; hub issues are worked by hand (no work admission/implementation) |
| `game-studio` | `0` (no work admission or implementation) | `docs/**` | Ad-hoc agents, `explore`/`research` labels, AI review, auto-fix and central merge are on; keep `work-admission` and `work-implement` off until a first run passes |
