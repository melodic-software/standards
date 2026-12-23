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
- `locally-owned`: deliberate repo-specific implementation or opt-out; untouched by sync.
- Omitted: irrelevant or unclassified.

Root files in `standards` (`README.md`, `REVIEW.md`) carry no ownership labels here because `standards` is the canonical source. Review lanes read root `REVIEW.md` from `main`.

Native adoption remains authoritative for package/`extends` refs, `github-iac` governance, live GitHub App access, and consumer workflow callers—except the synced thin-caller families below ([online link-check](#online-link-check-caller-components), [codeql-scan](#codeql-scan-caller-component), [security-scan](#security-scan-caller-component), [dependabot-automerge](#dependabot-automerge-caller-components), [pr-check-contract](#pr-check-contract-caller-components), [pr-review](#pr-review-caller-components), [pr-unblock](#pr-unblock-caller-component)). Managed-file enforcement runs inline inside `ci-workflows/.github/workflows/run-checks.yml@main` ([managed-files-guard](../components/managed-files-guard/README.md)).

## When a repository is synced

[`maintenance-sync-standards.yml`](../.github/workflows/maintenance-sync-standards.yml) picks the targets with [`compute-sync-targets.mjs`](compute-sync-targets.mjs):

| Start | Targets |
| --- | --- |
| Push to `main` that changes a synced file | The public targets it affects. |
| Every night, 06:17 UTC | Every private target. Private repositories pay for their CI, so they get a shared update up to a day later than public ones, in one sync pull request a night. |
| Manual start | The repositories named in `targets`, private ones included, or all of them when it is empty. Use it for an urgent fix, with `dry-run` off. |

The nightly run fails and syncs nothing while the newest run of any workflow on an open public sync pull request has failed or was cancelled. Its error names the pull request. A target is private when the [private repository inventory](../components/lychee/README.md#defaults-extensions-and-overrides) in `lychee.toml` lists it.

No scheduled run repeats a public sync, so every sync that writes waits in one queue, and [`queue: max`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) keeps a newer one from cancelling it. A manual start waits its turn too. If a public sync fails, rerun it or start the workflow by hand.

A sync also moves the target's `actions.lock` to the current `ci-workflows` and official action commits. A public repository gets those only with the next push that affects it, or by a manual start.

## Lifecycle

| Change | Required order |
| --- | --- |
| Adopt | Add to `managed`, merge upstream, review generated sync PR. |
| Update | Edit canonical source; sync proposes the delta. |
| Customize / Opt out | Move `managed` -> `locally-owned` upstream first ([ESCAPE-HATCHES.md](ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)); existing file stays intact. |
| Re-adopt | Move `locally-owned` -> `managed`; sync restores canonical payload. |
| Retire | Remove upstream ownership first, then delete downstream payload in a one-time PR. When the component stays on every target that has the file, list the file under its `previous-destinations` instead. Never list a workflow there: the lock step of the sync fails while the target's `actions.lock` still names the deleted file. |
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
2. Add native packages, workflow callers, permissions, and the `CI Status` gateway in the consumer repo.
3. Grant the organization sync GitHub App selected-repository access to the target (recorded by an org owner). Every real sync attests the App's full paginated installation set against the unfiltered manifest before minting per-target tokens—missing targets fail their own job; excess repositories warn; trust-root selection or changing snapshots fail the whole run. Never hand-copy managed bytes around a failed access check.
4. Review the generated materialization PR, verify CI, then enable required checks in `github-iac`.

## Non-synced and handoff consumers

- **Runner policy:** Not synced; enrolled repos (`claude-code-account-rotation`, `claude-code-plugins`, `dotfiles`, `github-iac`, `provisioning`; `ci-workflows` reads `policy.json` directly) run `components/runner-policy/` from `standards@main` via `download-standards`. Full routing, `.github/runner-policy.json`, exception, and grant contracts live in [`components/runner-policy/README.md`](../components/runner-policy/README.md). Verify repo visibility triggers in [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md#review-triggers).
- **Go analysis:** `go-analysis` materializes `.golangci.yml` byte-exact (`melodic-software/ci-runner`); workflow execution and tool pins live in `ci-workflows`.

## managed-files-guard

Standalone synced `pr-check-managed-files*.yml` callers are retired. Consuming repositories enable `melodic-software/ci-workflows/.github/actions/check-managed-files` inline inside `run-checks.yml@main` via `options-json: '{"managed-files-guard":true}'`, which gates `CI Status` without spawning a second PR workflow runner. Full details live in [`components/managed-files-guard/README.md`](../components/managed-files-guard/README.md).

## Online link-check caller components

Per-target `lychee-online-<repo>` components under `components/lychee-online/targets/` materialize `.github/workflows/maintenance-check-links-online.yml` calling `ci-workflows`' `check-links-online.yml` reusable with layered `lychee.toml` ([layering](../components/lychee/README.md#defaults-extensions-and-overrides); unique per-target cron slots per [ownership model](#ownership-model)). Scheduled runs require org property `link-check-online: true`. Opt-in steps and cron slots live in [`components/lychee-online/README.md`](../components/lychee-online/README.md).

## codeql-scan caller component

`codeql-scan` (`.github/workflows/maintenance-scan-codeql.yml`, `ubuntu-24.04`, public targets) materializes a single config-driven thin caller for `ci-workflows`' `maintenance-scan-codeql.yml@main`, which resolves `checks.codeql.languages` (or derives from `checks.languages`) from each target's default-branch `automation.json`. `ci-workflows` stays `locally-owned`. Details live in [`components/codeql-scan/README.md`](../components/codeql-scan/README.md).

## security-scan caller component

`security-scan-caller` (`.github/workflows/maintenance-scan-secrets-and-code.yml`, `PRIVATE_CI_RUNNER`, every private target) runs `ci-workflows`' `maintenance-scan-secrets-and-code.yml@main` once a week. Details live in [`components/security-scan/README.md`](../components/security-scan/README.md).

## dependabot-automerge caller components

`dependabot-automerge-caller` (`.github/workflows/pr-automerge-dependabot-hosted.yml`, `ubuntu-slim`, public targets) and `dependabot-automerge-fleet-caller` (`.github/workflows/pr-automerge-dependabot.yml`, `PRIVATE_CI_CONTROL_RUNNER`, fleet-enrolled private targets) materialize thin callers for `ci-workflows`' `pr-automerge-dependabot.yml@main`, which reads `components/dependabot-policy/policy.json` from `standards@main`. `ci-workflows` and `azure-iac` stay `locally-owned`. Details live in [`components/dependabot-automerge/README.md`](../components/dependabot-automerge/README.md).

Those callers use `GITHUB_TOKEN`, which cannot add a pull request to a merge queue. [`pr-automerge-dependabot-fleet.yml`](../.github/workflows/pr-automerge-dependabot-fleet.yml) here runs the same policy once an hour for every target that manages one of the two callers, with the sync App and one token per repository. It merges or queues an update only when the default branch requires `CI Status` and GitHub reports the pull request ready. This log is public, so a private repository gets counts only. Scheduled runs only report until a manual run with `dry-run` off has passed; then the callers can go.

## pr-check-contract caller components

`pr-check-contract-caller` (`ubuntu-slim`, public targets) and `pr-check-contract-fleet-caller` (`PRIVATE_CI_CONTROL_RUNNER`, fleet-enrolled private targets via `dest-overrides`) materialize `.github/workflows/pr-check-contract.yml` calling `ci-workflows`' `check-pr-contract@main`, which reads `checks.prContract` from base-branch `automation.json`. `ci-workflows` stays `locally-owned`. Details live in [`components/pr-check-contract/README.md`](../components/pr-check-contract/README.md).

## pr-review caller components

`pr-review-caller` (`ubuntu-slim` / `ubuntu-24.04`, public targets), `pr-review-version-bump-caller` (same hosted runners plus downstream `pr-automerge-version-bump` for `melodic-ai` via `dest-overrides`), `pr-review-fleet-caller` (`PRIVATE_CI_CONTROL_RUNNER` / `PRIVATE_CI_REVIEW_RUNNER` + `ubuntu-slim` control runner, fleet-enrolled private targets without version-bump via `dest-overrides`), and `pr-review-fleet-version-bump-caller` (same fleet runners plus downstream `pr-automerge-version-bump` for `melodic-ai`) materialize `.github/workflows/on-pull-request-review.yml` calling `verify-trigger.yml@main`, `resolve-pr-review-trigger@main`, `review-pull-request.yml@main`, and optionally `pr-automerge-version-bump.yml@main`. `ci-workflows` and `dotfiles` stay `locally-owned`. Details live in [`components/pr-review/README.md`](../components/pr-review/README.md).

## pr-unblock caller component

`pr-unblock-caller` (`ubuntu-slim` / `ubuntu-24.04`, public targets) materializes `.github/workflows/on-pull-request-unblock.yml` calling `verify-trigger.yml@main` (on `workflow_dispatch`) and `unblock-pull-request.yml@main` (on `workflow_run` from `On Pull Request Review` / `PR Require Checks` or verified `workflow_dispatch`). `ci-workflows` and `claude-code-plugins` stay `locally-owned`, and private repositories remain unenrolled under the `$0` hosted-billing policy. Details live in [`components/pr-unblock/README.md`](../components/pr-unblock/README.md).
