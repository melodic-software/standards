# Exact materialization

Owns standards files that must physically exist in downstream repositories rather than being consumed via packages, native `extends`, or platform controls.

- [`sync-manifest.yml`](sync-manifest.yml): desired-state manifest ([schema](sync-manifest.schema.json), validated independently by `yq` + `validate-sync-manifest.mjs` and the Node `yaml` engine in [`sync-manifest.mjs`](sync-manifest.mjs) via [`sync-manifest.sh`](sync-manifest.sh)).
- [`THREAT-MODEL.md`](THREAT-MODEL.md): trust boundaries, fail-closed guarantees, and security review triggers.
- [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md): why no credential is needed while `standards` is public and republication limits.
- [`governance-process.md`](governance-process.md): copy-adoption back-links, drift checks, and normative-doc reconciliation.
- [`ESCAPE-HATCHES.md`](ESCAPE-HATCHES.md): consumer-facing index of opt-outs and target filters.

## Ownership model

Each component maps fixed source files to default destinations (one owner per destination; `validate` rejects collisions and nesting). Targets may set `dest-overrides.<component>.<source>` for repo-specific paths (e.g., chezmoi `dot_` names or action-local paths) and `automerge: false` (default `true`) to opt out of sync PR auto-merge.

- `managed`: byte-exact and mode-exact copy from this repo. No templates, transforms, or apply-time merges; per-target differences require separate source files (e.g., `components/claude-settings/targets/<repo>/settings.json`, checked against `base/settings.json` by [`check-claude-settings-targets.sh`](check-claude-settings-targets.sh)).
- `locally-owned`: deliberate repo-specific implementation or opt-out; untouched by sync.
- Omitted: irrelevant or unclassified.

Root files in `standards` (`README.md`, `REVIEW.md`, `AGENTS.md`, `CLAUDE.md`) carry no ownership labels here because `standards` is the canonical source. Review lanes read root `REVIEW.md` from `main`; `AGENTS.md` carries only `## Code Review Rules` ([code-review-rules](../components/code-review-rules/README.md)).

Native adoption remains authoritative for package/`extends` refs, `github-iac` governance, live GitHub App access, and consumer workflow callers—except the four synced thin-caller families below ([managed-files-guard](#managed-files-guard-caller-component), [online link-check](#online-link-check-caller-components), [dependabot-automerge](#dependabot-automerge-caller-components), [factory-work](#factory-work-caller-component)).

## Lifecycle

| Change | Required order |
| --- | --- |
| Adopt | Add to `managed`, merge upstream, review generated sync PR. |
| Update | Edit canonical source; sync proposes the delta. |
| Customize / Opt out | Move `managed` -> `locally-owned` upstream first ([ESCAPE-HATCHES.md](ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component)); existing file stays intact. |
| Re-adopt | Move `locally-owned` -> `managed`; sync restores canonical payload. |
| Retire | Remove upstream ownership first, then delete downstream payload in a one-time PR. |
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

### Cloud plugin baseline

Cloud snapshots install catalog plugins where `defaultEnabled` is unset or `true` ([cloud-environment](../components/cloud-environment/README.md#plugin-install)). Each repo's `.claude/settings.json` records only deltas (`true` opt-ins, `false` opt-outs); materialized targets edit `components/claude-settings/targets/<repo>/settings.json`.

## Adopting a new repository

1. Separate shared policy from repo-specific policy; add only exact materializations to `sync-manifest.yml` (`locally-owned` only for deliberate exceptions).
2. Add native packages, workflow callers, permissions, and the `CI Status` gateway in the consumer repo.
3. Grant the organization sync GitHub App selected-repository access to the target (recorded by an org owner). Every real sync attests the App's full paginated installation set against the unfiltered manifest before minting per-target tokens—missing targets fail their own job; excess repositories warn; trust-root selection or changing snapshots fail the whole run. Never hand-copy managed bytes around a failed access check.
4. Review the generated materialization PR, verify CI, then enable required checks in `github-iac`.

## Non-synced and handoff consumers

- **Runner policy:** Not synced; enrolled repos (`claude-code-account-rotation`, `claude-code-plugins`, `dotfiles`, `github-iac`, `medley`, `provisioning`; `ci-workflows` reads `policy.json` directly) run `components/runner-policy/` from `standards@main` via `download-standards`. Full routing, `.github/runner-policy.json`, exception, and grant contracts live in [`components/runner-policy/README.md`](../components/runner-policy/README.md). Verify repo visibility triggers in [`REVIEW-CREDENTIAL.md`](REVIEW-CREDENTIAL.md#review-triggers).
- **Go analysis:** `go-analysis` materializes `.golangci.yml` byte-exact (`melodic-software/ci-runner`); workflow execution and tool pins live in `ci-workflows`.
- **Lefthook .NET:** `lefthook-dotnet` materializes `.lefthook/dotnet.yml` and `.lefthook/dotnet-format-staged.mjs`; consumers own only `.lefthook/dotnet-format.json` (`schemaVersion: 1`, repo-relative `workspace`). See [`components/lefthook-dotnet/README.md`](../components/lefthook-dotnet/README.md).

## managed-files-guard caller component

`managed-files-guard-caller` (`.github/workflows/pr-check-managed-files-hosted.yml`, `ubuntu-24.04`, public targets) and `managed-files-guard-fleet-caller` (`.github/workflows/pr-check-managed-files.yml`, `melodic-ubuntu-24.04-x64`, fleet-enrolled private targets) materialize thin callers for `ci-workflows/.github/actions/check-managed-files` (job `pr-check-managed-files` / `PR Check Managed Files`; workflow `name:` per [workflow-files](../components/github-actions-conventions/README.md#workflow-files)). `ci-workflows` and `claude-code-plugins` remain `locally-owned`. Full details live in [`components/managed-files-guard/README.md`](../components/managed-files-guard/README.md).

## Online link-check caller components

Per-target `lychee-online-<repo>` components under `components/lychee-online/targets/` materialize `.github/workflows/maintenance-check-links-online.yml` calling `ci-workflows`' online link-check reusable with layered `lychee.toml` ([layering](../components/lychee/README.md#defaults-extensions-and-overrides); unique per-target cron slots per [ownership model](#ownership-model)). Scheduled runs require org property `link-check-online: true`. Opt-in steps and cron slots live in [`components/lychee-online/README.md`](../components/lychee-online/README.md).

## dependabot-automerge caller components

`dependabot-automerge-caller` (`.github/workflows/pr-automerge-dependabot-hosted.yml`, `ubuntu-24.04`, public targets) and `dependabot-automerge-fleet-caller` (`.github/workflows/pr-automerge-dependabot.yml`, `melodic-ubuntu-24.04-x64`, fleet-enrolled private targets) materialize thin callers for `ci-workflows`' `pr-automerge-dependabot.yml@main`, which reads `components/dependabot-policy/policy.json` from `standards@main`. `ci-workflows` and `medley` stay `locally-owned`. Details live in [`components/dependabot-automerge/README.md`](../components/dependabot-automerge/README.md).

## factory-work caller component

`factory-work-caller` (`.github/workflows/factory-work.yml`, `ubuntu-24.04`, opt-in public targets only) materializes the thin two-job caller routing triggers through `ci-workflows/.github/workflows/_factory-gate.yml@main` and `factory-work.yml@main`. Under the `$0` private-repo hosted-runner policy, it is never assigned to private targets; `ci-workflows` (hosts the reusable itself) and `claude-code-plugins` stay `locally-owned`. Details live in [`components/factory-work/README.md`](../components/factory-work/README.md).
