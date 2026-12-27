# Exact materialization

Owns standards files that must physically exist in downstream repositories rather than being consumed via packages, native `extends`, or platform controls.

- [`sync-manifest.yml`](sync-manifest.yml): desired-state manifest ([schema](sync-manifest.schema.json), validated independently by `yq` + `validate-sync-manifest.mjs` and the Node `yaml` engine in [`sync-manifest.mjs`](sync-manifest.mjs) via [`sync-manifest.sh`](sync-manifest.sh)).
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.
- [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md): why no credential is needed while `standards` is public and republication limits.
- [`governance-process.md`](governance-process.md): copy-adoption back-links, drift checks, and normative-doc reconciliation.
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
| Push to `main` that changes a synced file | The public targets it affects, and every other public target whose files differ from `main` here, for example after a sync that was skipped because its pull request was in a merge queue. |
| Every night, 06:17 UTC | Every private target. Private repositories pay for their CI, so they get a shared update up to a day later than public ones, in one sync pull request a night. Also every public target whose files differ from `main` here; on Mondays, every public target. |
| Manual start | The repositories named in `targets`, private ones included, or all of them when it is empty. Use it for an urgent fix, with `dry-run` off. |

The nightly run skips a public target while the newest run of any workflow on its open sync pull request has failed or was cancelled, and syncs the others. It opens one issue here for each skipped target, with the way to fix it, and closes the issue once the target is no longer skipped. A target is private when the [private repository inventory](../components/lychee/README.md#defaults-extensions-and-overrides) in `lychee.toml` lists it.

A push run leaves out a target that it does not affect while that target's sync pull request fails in the same way. If GitHub cannot be read, a push run warns and syncs only the targets it affects.

Both runs compare the files of a public target, or of its open sync pull request, with the files the sync would write; the Monday night run skips this, because it selects every target. A push run does not check a target that a later push affects, because the run of that push syncs it. The next push can be a day away, so every sync that writes waits in one queue, and [`queue: max`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) keeps a newer one from cancelling it. A manual start waits its turn too. If a public sync fails, rerun it or start the workflow by hand. The next push or nightly run repeats it only while a synced file still differs.

A sync that changes a file also moves the target's `actions.lock` to the current `ci-workflows` and official action commits. The Monday run does that for every target, also when no synced file changed. For an urgent action fix, start the workflow by hand with `advance-own` on and `dry-run` off; [`apply-sync-components`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/apply-sync-components) reads that input from the start event.

## Lifecycle

| Change | Required order |
| --- | --- |
| Adopt | Add to `managed`, merge upstream, review generated sync PR. |
| Update | Edit canonical source; sync proposes the delta. |
| Customize / Opt out | Move `managed` -> `locally-owned` upstream first ([ESCAPE-HATCHES.md](ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)); existing file stays intact. |
| Re-adopt | Move `locally-owned` -> `managed`; sync restores canonical payload. |
| Retire | Remove upstream ownership first, then delete downstream payload in a one-time PR. When the component stays on every target that has the file, list the file under its `previous-destinations` instead. |
| Relocate | Change destination and list old path under `previous-destinations`; sync writes new path and deletes tracked regular old file atomically. Remove entry after convergence. |
| Reconcile | Periodic drift check confirms canonical minimum content in diverged `locally-owned` files without auto-overwriting. |

Deselection never deletes downstream files; `apply` only removes tracked regular files listed in `previous-destinations` and refuses untracked/symlink entries before writing.

## Commands

All commands validate the full manifest before running:

```sh
distribution/sync-manifest.sh validate --source-root . --manifest distribution/sync-manifest.yml
distribution/sync-manifest.sh plan --source-root . --manifest distribution/sync-manifest.yml --targets melodic-software/ci-workflows
```

`matrix` emits JSON for the reusable sync workflow; single-target commands (`mappings`, `dest-paths`, `retired-paths`, `apply`) take `--target OWNER/REPO` (`apply` also takes `--target-root DIR`, reconciles bytes + mode, never commits/pushes/merges).

## Adopting a new repository

1. Separate shared policy from repo-specific policy; add only exact materializations to `sync-manifest.yml` (`locally-owned` only for deliberate exceptions).
2. Add native packages, workflow callers, permissions, and the `CI Status` gateway in the consumer repo. Set `"conventions": { "standardsRepository": "melodic-software/standards" }` in its `automation.json` as the canonical config home, and keep legacy `standards_repository: melodic-software/standards` in `docs/conventions/source-control.yaml` during migration until [`managed-files-guard`](../components/managed-files-guard/README.md) retires the YAML link check.
3. Check that the organization sync GitHub App can reach the target. It has access to all repositories of the organization. Every real sync attests the App's full paginated installation set against the unfiltered manifest before minting per-target tokens—a target that the App cannot reach fails its own job, and an active repository that is no target gives a warning. An archived one gives none. A trust root (`azure-iac`) that is no target, or a repository set that changes during the check, fails the whole run. Never hand-copy managed bytes around a failed access check.
4. Review the generated materialization PR, verify CI, then enable required checks in `github-iac`.

## Non-synced and handoff consumers

- **Runner policy:** Not synced. `run-checks.yml@main` runs `components/runner-policy/` from `standards@main` next to zizmor, and some repositories also run it in a step of their own. The contracts of the shared workflows live in [`components/runner-policy/README.md`](../components/runner-policy/README.md). Verify repo visibility triggers in [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md#review-triggers).
- **Go analysis:** `go-analysis` materializes `.golangci.yml` byte-exact; workflow execution and tool pins live in `ci-workflows`.

## managed-files-guard

Runs inline in `run-checks.yml@main` and gates `CI Status`. Details live in [`components/managed-files-guard/README.md`](../components/managed-files-guard/README.md).

## Online link-check caller components

Per-target `lychee-online-<repo>` components under `components/lychee-online/targets/` materialize `.github/workflows/maintenance-check-links-online.yml` calling `ci-workflows`' `check-links-online.yml` reusable with layered `lychee.toml` ([layering](../components/lychee/README.md#defaults-extensions-and-overrides); unique per-target cron slots per [ownership model](#ownership-model)). Scheduled runs require org property `link-check-online: true`. Opt-in steps and cron slots live in [`components/lychee-online/README.md`](../components/lychee-online/README.md).

## codeql-scan caller component

`codeql-scan` (`.github/workflows/maintenance-scan-codeql.yml`, public targets) materializes a single config-driven thin caller for `ci-workflows`' `maintenance-scan-codeql.yml@main`, which resolves `checks.codeql.languages` (or derives from `checks.languages`) from each target's default-branch `automation.json`. Details live in [`components/codeql-scan/README.md`](../components/codeql-scan/README.md).

## security-scan caller component

`security-scan-caller` (`.github/workflows/maintenance-scan-secrets-and-code.yml`, every private target) runs `ci-workflows`' `maintenance-scan-secrets-and-code.yml@main` once a week. Details live in [`components/security-scan/README.md`](../components/security-scan/README.md).

## Dependabot merges

[`pr-automerge-dependabot-fleet.yml`](../.github/workflows/pr-automerge-dependabot-fleet.yml) runs the merge policy of [`components/dependabot-policy`](../components/dependabot-policy/README.md) once an hour for every repository in its `MERGE_REPOSITORIES` list, with the sync App and one token per repository. No repository needs a workflow of its own for this. It merges or queues an update only when the default branch requires `CI Status` and GitHub reports the pull request ready. The label `do-not-merge` or `needs-human`, or a draft, holds an update; turning auto-merge off does not, because the next run arms it again. This log is public, so a private repository gets counts only. A repository outside the list only ever gets a report. To stop all real merges, empty the list or disable the workflow.

The same run also merges or queues pull requests of the other accounts in [`trusted-actors.json`](../components/trusted-actors/trusted-actors.json), except sync, release and version-bump ones. Each needs a passing code and security review of its exact commit, which the job reads from the review run itself. A draft, a hold label, an unresolved review comment, a listed path or content that no reviewer was shown keeps it open. [What the central merge job may merge](https://github.com/melodic-software/ci-workflows/blob/main/docs/automation-policy.md#what-the-central-merge-job-may-merge) has every rule. To keep a pull request open, for example because it waits for a release, make it a draft or add `do-not-merge`; the job does not read a request to wait in the description. If the pull request is already in the merge queue, also remove it from the queue, because a draft stays queued. To stop this part alone, remove `session-pull-requests` from the merging job.

Where `DEPENDABOT_REVIEW_ENABLED` is `true` for this repository, the daily 14:37 UTC run writes one comment on each Dependabot pull request that has been open for more than a day without a hold label. Its own list, `REPOSITORIES`, also names the repositories that merge updates themselves or by hand. The comment says what to do next.

`azure-iac` is not in the list: a merge there can lead to a deploy, so its own `pr-automerge-dependabot.yml` turns package auto-merge off. `ci-workflows` merges through its `pr-automerge-dependabot-queue.yml`.

## pr-check-contract caller component

`pr-check-contract-caller` materializes `.github/workflows/pr-check-contract.yml` calling `ci-workflows`' `check-pr-contract@main`, which reads `checks.prContract` from base-branch `automation.json`. Details live in [`components/pr-check-contract/README.md`](../components/pr-check-contract/README.md).

## pr-review caller components

`pr-review-caller` and `pr-review-version-bump-caller` (the same plus downstream `pr-automerge-version-bump` for `melodic-ai`, mapped via `dest-overrides`) materialize `.github/workflows/on-pull-request-review.yml` calling `verify-trigger.yml@main`, `pr-review-resolve-trigger.yml@main`, `review-pull-request.yml@main`, and optionally `pr-automerge-version-bump.yml@main`. Details live in [`components/pr-review/README.md`](../components/pr-review/README.md).

## pr-unblock caller component

`pr-unblock-caller` materializes `.github/workflows/on-pull-request-unblock.yml` calling `verify-trigger.yml@main` (on `workflow_dispatch`) and `unblock-pull-request.yml@main` (on `workflow_run` from `On Pull Request Review` / `PR Require Checks` or verified `workflow_dispatch`). Non-`failure` `workflow_run` completions of either upstream workflow short-circuit with zero runner allocation (manual `workflow_dispatch` remains available for edge cases), and private-repository enrollment is bounded to `tier-0-ghec` only (max 2 rounds). Details live in [`components/pr-unblock/README.md`](../components/pr-unblock/README.md).

## ad-hoc-agent and stateful-verify opt-in caller components

- `ad-hoc-agent-caller` materializes `.github/workflows/on-ad-hoc-agent.yml` calling `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@main` (`actions.lock: []`), accepting `capability`, `mode` (`readonly`, `draft-pr`, or `pr`), `hold`, `task_instructions`, `issue_artifact_ref`, `exclude_paths`, `context_repos`, `context_repo_ids`, `prefetch_urls`, and `base_branch` for operator/console dispatch.
- `gardening-schedule-caller` (public `$0` Actions targets only) materializes `.github/workflows/on-gardening-schedule.yml` calling `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@main` (`actions.lock: []`) on staggered weekly schedules (Monday `simplify-code`, Tuesday `tidy-code`, Wednesday `perf-hill-climb`, Thursday `retro-audit`, Friday `doc-ablation`, `readonly` default) plus manual `workflow_dispatch` (`simplify-code`, `tidy-code`, `scan-architecture`, `doc-ablation`, `retro-audit`, `perf-hill-climb`). Private repositories stay `workflow_dispatch`-only (`ad-hoc-agent-caller`) so private Actions minutes remain protected.
- `preview-deploy-caller` (opt-in) materializes `.github/workflows/on-preview-deploy.yml` calling `melodic-software/ci-workflows/.github/workflows/release-deploy-preview.yml@main` (`actions.lock: []`, `cloudflare-workers-assets`), triggered only on `workflow_dispatch` (`lifecycle` `ephemeral` | `persistent`, `project_name`, `build_dir`, `target_number` for Issue or PR, `preview_alias`) or same-repo pull requests carrying the `preview` label, with optional `PREVIEW_DEPLOY_TOKEN` and `PREVIEW_DEPLOY_ACCOUNT_ID` secrets that fail soft as `skipped-unconfigured` when absent. Details live in [`components/preview-deploy/README.md`](../components/preview-deploy/README.md).
- `stateful-verify-caller` materializes `.github/workflows/pr-verify-stateful.yml` calling `melodic-software/ci-workflows/.github/workflows/pr-verify-stateful.yml@main` (`actions.lock: []`), running repo-declared `checks.statefulVerification` (`advisory` by default) and publishing optional fail-soft PR artifact previews on same-repo pull requests.

## Wave 1 private repository cloud factory rollout contract

Before enrolling private repositories into autonomous cloud factory callers (`issue-triage-caller`, `command-label-caller`, `work-admission-caller`, `work-implement-caller`, `ad-hoc-agent-caller`), pin conservative CONWIP (`highWater: 1` or `2`) and apply repository-specific gardening `excludePaths` so automated runs never rewrite high-trust host configs, secrets templates, or creative/primary corpora:

| Private repository | CONWIP `highWater` | Required `excludePaths` | Branch-write note |
| --- | --- | --- | --- |
| `azure-iac` | `1` | `docs/**`, `eng/**`, `**/packages.lock.json`, `**/package-lock.json` | Security-hold `src/lanes-token-broker/**` |
| `github-iac` | `1` | `docs/history/**`, `enterprise/**`, `.github/governance-verify/manifest/**`, `**/packages.lock.json`, `package-lock.json` | Governed ruleset/IaC path |
| `dotfiles` | `1` | `private_dot_ssh/**`, `dot_claude/**`, `dot_gemini/**`, `dot_config/**`, `dot_docker/**`, `dot_nuget/**`, `dot_playwright/**`, `.chezmoidata/**`, `AppData/**`, `Documents/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); full pipeline enabled (`work-admission`, `work-implement`, bounded `pr-unblock`) |
| `provisioning` | `1` | `hosts/**`, `tailscale/**`, `cloudflare/**`, `data/**`, `runbooks/**`, `jobs/**` | Scoped `refs/heads/automation/*` branch-writes opened via `melodic-software/github-iac#1366` (live); `ad-hoc` + bounded `pr-unblock` enabled |
| `claude-code-proxy` | `2` | `skills/**`, `docs/**`, `uv.lock` | Full cloud factory eligible |
| `songwriting` | `1` | `songs/**`, `library/**`, `practice/**`, `research/**` | Keep gardening off creative prose; scope strictly to `templates/**` / `tests/**` |
| `knowledge-corpus` | `1` | `sources/**`, `courses/**`, `docs/**` | Keep `/no-prose` and de-slop off imported corpus |
| `control-hub` | `0` (disabled) | `repos/**`, `docs/**` | `AGENTS.md:20-21`: discovery + read-only `ad-hoc-agent` only; hub issues are worked by hand (no work admission/implementation) |
| `game-studio` | `0` (ad-hoc/explore only) | `docs/**` | `ad-hoc-agent-caller` + `command-label-caller` (`explore`/`research`) enrolled; keep `work-admission` and `work-implement` off until first dogfooding run passes |
