# Worktree Reap

Deterministic, harness-agnostic git worktree reaper ([`worktree-reap.sh`](worktree-reap.sh))
that removes clean, landed, non-active worktrees while preserving dirty, unlanded, locked,
in-use, or held-file worktrees and writing recovery refs and archives before every removal.
Each run also deletes the empty folders directly under each root. A full clone inside a root stays;
it gets one `skip full-clone` line.

Discovery scans both depth-1 (`<root>/<worktree>`) and depth-2 (`<root>/<repo>/<worktree>`)
layouts under each configured root and removes local branches when git considers them merged
or when `landed-work.sh` proved their commits landed and a recovery ref was written at HEAD.

A process uses a worktree when its working directory, an open file, a mapped file, its program
file or a path in its arguments lies inside. Terminals and language servers count through these.
An agent session or a live claim counts too. A program that only watches the folder, as an open
editor does, does not count: it keeps running when the folder goes. Windows also refuses to rename
a folder while a program has a file open or watches a subfolder in it, and that keeps the worktree.

## Usage and configuration

Run `bash components/worktree-reap/worktree-reap.sh --help` for CLI flags,
recovery behavior, and the `WORKTREE_REAP_EXTENSION` protocol
(`WORKTREE_REAP_EXTENSION` cannot force removal of a kept worktree; a path that
names no file exits `2` and removes nothing). Additional environment overrides
not spelled out in `--help`: `WORKTREE_STALE_DAYS` (default `14`),
`WORKTREE_HELD_RELEASE_DAYS` (defaults to `WORKTREE_STALE_DAYS`),
`WORKTREE_RECOVERY_MAX_ARCHIVE_MIB` (default `1024`), and
`WORKTREE_RECOVERY_MIN_FREE_PERCENT` (default `10`).

## Copies

`lib/yaml-subset.awk` is a copy of `components/lefthook/lib/yaml-subset.awk`, kept byte-identical
here for the self-contained archive layout below. Every script finds its helpers relative to its
own folder.

## Pruning `[gone]` local branches

[`prune-gone-branches.sh`](prune-gone-branches.sh) is a standalone, fail-closed pruner for
non-checked-out local branches whose upstream tracking ref is `[gone]` (skipping `main`, `master`,
`HEAD`, and the resolved `origin/HEAD` default branch). Each candidate must prove landed against the
resolved base (`--base`, `origin/HEAD`, `origin/main`, or `origin/master`) via offline checks
(`ancestor`, `tree-equal`, `patch-id`) or optional `--merged-pr-proof` GraphQL OID proof via
`lib/gh.sh`.

With `WORKTREE_PRUNE_GONE_BRANCHES=1`, the reaper combines both lists and CLI
paths with the repos it found through linked worktrees. Each common Git directory
is processed once, even when paths overlap. Extra paths work when the worktree
root is empty or missing. They only expand branch pruning.

The reaper runs `git fetch --prune` for repos with linked worktrees on live runs.
Repos skipped after a failed fetch or workspace check stay excluded. The pruner
reads local upstream status without fetching. Refresh standalone repos with
`git fetch --prune` or your usual sync job before pruning to see remote deletions.

Before deleting a branch, the pruner saves and verifies its exact tip under
`refs/reaped/gone/<utc>/<slug>`. Names that need sanitizing or shortening include
a hash of the original name. Same-second collisions get a numeric suffix.
The pruner deletes the branch only if its tip still matches the saved commit.
A failed recovery write keeps the branch. If deletion fails or is blocked,
the pruner tries to roll back the new ref only if the branch still exists.
If the branch disappeared or rollback failed, the failure line names the recovery ref.
To restore a branch, use `git branch <branch> <ref>` with the `branch` and
`recovery_ref` values from the log. This restores the
commit history. Set up tracking separately if needed. Live runs expire old
refs when they next visit the repo. A dry run leaves refs unchanged.

```bash
WORKTREE_PRUNE_GONE_BRANCHES=1 bash components/worktree-reap/worktree-reap.sh \
  --prune-repo-root ~/repos --prune-repo-dir ~/projects/example --dry-run
bash components/worktree-reap/prune-gone-branches.sh --repos-root ~/repos --dry-run --merged-pr-proof
bash components/worktree-reap/prune-gone-branches.sh --repo-dir /path/to/repo --merged-pr-proof
```

## Retired clones

With `WORKTREE_RETIRED_CLONES_ROOT` set to the ghq root, each run also cleans up the clones in
`<root>/github.com/<owner>/<name>`, after the worktrees and the `[gone]` branches:

| GitHub says | Action |
| --- | --- |
| Archived | Remove the clone |
| Renamed, and the new name has its own clone | Remove the old clone |
| Renamed | Rename the folder and point `origin` at the new name |
| No such repository | Keep it: it may be the last copy, or `gh` lacks access |
| No complete answer | Change nothing |

It acts only on repositories that the `gh` login administers, so other people's repositories stay.

A clone goes only when GitHub can give all of it back. These keep it: a linked worktree, a file
that is changed, untracked or hidden by an index flag, a stash, an ignored file outside the
built-in regenerable folders of [`worktree-held-files.sh`](worktree-held-files.sh), a commit under
any ref or `HEAD` that no branch, tag or pull request on GitHub contains, an annotated tag that
GitHub lacks, an operation in progress,
an initialized submodule, an unexpired recovery archive of one of its worktrees, and a process or
agent session in the folder. Recovery refs and the branches of other remotes count as refs; the
remote-tracking refs of `origin` do not, because they only repeat what GitHub had. The removal
writes no archive, so `WORKTREE_ARCHIVED_REGENERABLE` and `worktree_regenerable_folders` do not
apply.

A rename needs only no linked worktree, no operation in progress, no initialized submodule and no
process. Each kept clone gets one `skip` line with the reason and the fix.

The removal first renames the folder to `.retired-<name>` and checks it again, then renames it to
`.deleting-retired-<name>` and deletes it. After an interruption, the next run puts the first back and
deletes the second. A dry run changes nothing in a clone.

## Self-contained layout

`components/worktree-reap/` must stay self-contained (all helper scripts and
`lib/` inside this folder) so scheduled jobs can extract it via
`git archive refs/remotes/origin/main -- components/worktree-reap`.
