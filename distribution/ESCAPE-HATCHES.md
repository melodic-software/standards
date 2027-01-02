# Escape hatches

Sanctioned ways a consuming repository steps outside a synced default (ordered
by the [Lifecycle](README.md#lifecycle) table).

## Opting a repository out of a managed component

Never patch a `managed` copy downstream: `CI Status` fails on hand-edits
([managed-files-guard](../components/managed-files-guard/README.md)) and the
next sync overwrites them. Fix defects upstream here; a downstream PR needing
the merged fix early may carry an exact byte- and mode-identical copy.

To opt out or customize, open a PR here moving the component from `managed` to
`locally-owned` in [`distribution/sync-manifest.yml`](sync-manifest.yml) with a
`reason` (and end condition, if known); `sync-manifest.sh validate` rejects
missing reasons. A component with `every-target: true` stands in no `managed`
list, so only add the `locally-owned` entry. Once merged, sync never touches that file.

## Scoping an engine run

Every [engine command](README.md#commands) validates the complete manifest
first (`validate` accepts no target filters). Run
`distribution/sync-manifest.sh --help` for target filter flags (`--targets`,
`--target`, `--target-root`). `update-shared-files` also requires
`--target OWNER/REPO --target-root DIR`; both `apply` and `update-shared-files`
verify that the checkout's `origin` matches the target before writing, and
`apply` deletes unchanged [retired copies](README.md#lifecycle).

## Skipping Lefthook lanes

- **Durable:** Add the job's tag or name to `exclude_tags` in `.lefthook/repository.yml`
  ([lefthook overrides](../components/lefthook/README.md#extensibility-and-overrides)).
  That file must not name a job tagged `security` or `guardrails`, nor
  `standards-pre-push-preflight`, nor a tag of one of them or the name or tag
  of a group around it. `lint`, `standards-lint` and `standards-pipeline`
  contain the content scan, so list the single lint jobs instead
  ([managed-files-guard](../components/managed-files-guard/README.md) checks
  it at a push). To change or skip one of them,
  [opt out](#opting-a-repository-out-of-a-managed-component) of the managed
  `lefthook.yml` instead, so that the manifest records the reason.
- **One-off (human-only):** Use `LEFTHOOK=0` for a single command (in
  PowerShell, unset `$env:LEFTHOOK` immediately because assignments are
  session-scoped). Agent sessions
  [never bypass hooks](../standards/process/agent-safety.md#never-bypass-a-hook).
