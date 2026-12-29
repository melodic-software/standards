# Escape hatches

The sanctioned ways a consuming repository steps outside a synced default.
This document owns the opt-out and customization procedure; the
[Lifecycle](README.md#lifecycle) table in the distribution README orders the
manifest moves and cites it.

## Opting a repository out of a managed component

Any file this manifest marks `managed` for a repository is replaced on the
next sync, and a pull request there that edits one by hand fails `CI Status`
([managed-files-guard](../components/managed-files-guard/README.md)). When a
managed copy is wrong, fix the cause upstream in `melodic-software/standards`
and let the sync carry the correction back. Never patch the materialized copy
downstream. A pull request that needs the merged correction together with its own
change may carry an exact copy of the source file, with the same file mode.

To opt a repository out of a managed component, or to customize its copy,
propose a `melodic-software/standards` pull request moving the component from
`managed` to `locally-owned` for that repository in
[`distribution/sync-manifest.yml`](sync-manifest.yml). The synchronizer never
reads, changes, or deletes a `locally-owned` file, so after that change lands
the repository may edit or delete its copy in an ordinary local pull request.
The manifest PR is where the exception is recorded and reviewed: one visible
decision upstream instead of a fight against the sync bot downstream. Write
the reason, and what would end the exception where that is known, in the
`reason` field of the `locally-owned` entry. Validation fails without one:

```yaml
locally-owned:
  codeql-scan:
    reason: >-
      Hosts the maintenance-scan-codeql.yml reusable itself and calls it with `$/` from
      maintenance-scan-codeql-caller.yml.
```

## Scoping an engine run to specific targets

Every [engine command](README.md#commands) validates the complete manifest
first. Validation is never scoped down, and `validate` accepts no target
filters at all. The filters below narrow which targets a run then acts on:

- `--targets OWNER/REPO[,OWNER/REPO...]`, for `matrix` and `plan` only: an exact
  comma-separated allowlist; empty (or omitted) selects every target in
  manifest order. Use it to dry-run one repository's plan without walking the
  fleet.
- `--target OWNER/REPO`, for `mappings`, `dest-paths`, `retired-paths`, `apply`, and
  `update-shared-files`: the single target the command operates on. The last two also verify
  that the checkout's `origin` URL identifies that repository before writing anything.
- `--target-root DIR`, for `apply` and `update-shared-files`: the local, disposable target checkout
  that receives the files. `apply` never commits, pushes, or merges,
  and deletes only [retired copies](README.md#lifecycle) that the target has not changed; a wrong
  result is discarded with the checkout.

## Skipping Lefthook lanes

- **Durable, per-repository:** list the job's tag or name under the hook's `exclude_tags`
  in the repository's `lefthook.yml`, as the
  [lefthook README](../components/lefthook/README.md#extensibility-and-overrides)
  describes. Durable exceptions belong in the committed config where review
  sees them. Where that file is `managed`, first
  [opt the repository out](#opting-a-repository-out-of-a-managed-component) of its copy.
- **One-off, human-only:** the `LEFTHOOK=0` environment variable skips every
  hook for a single command: `LEFTHOOK=0 git commit …` in a POSIX shell. In
  PowerShell the assignment is session-scoped, not command-scoped, so unset it
  immediately after:

  ```powershell
  $env:LEFTHOOK = '0'; git commit …; Remove-Item Env:LEFTHOOK
  ```

  Agent sessions [never bypass hooks](../standards/process/agent-safety.md#never-bypass-a-hook).
  Humans remain trusted to do it sparingly and to fix the underlying hook failure instead
  of making bypass a habit.
