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

## Usage

```bash
bash components/worktree-reap/worktree-reap.sh --dry-run
bash components/worktree-reap/worktree-reap.sh
bash components/worktree-reap/worktree-reap.sh --root ~/worktrees --reap-after-hours 24
```

## Configuration

Neutral environment variables take precedence, with fallback to legacy
`CLAUDE_PLUGIN_OPTION_*` names for backward compatibility:

- `WORKTREE_REAP_AFTER_HOURS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_REAP_AFTER_HOURS`, default `48`; overridden by `--reap-after-hours N`)
- `WORKTREE_GONE_AFTER_HOURS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_GONE_AFTER_HOURS`, default `1`; overridden by `--gone-after-hours N`): minimum age in hours for `[gone]` upstream branches
- `WORKTREE_STALE_DAYS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_STALE_DAYS`, default `14`)
- `WORKTREE_HELD_RELEASE_DAYS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_HELD_RELEASE_DAYS`, defaults to `WORKTREE_STALE_DAYS`)
- `WORKTREE_RECOVERY_MAX_ARCHIVE_MIB` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_RECOVERY_MAX_ARCHIVE_MIB`, default `1024`)
- `WORKTREE_RECOVERY_MIN_FREE_PERCENT` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_RECOVERY_MIN_FREE_PERCENT`, default `10`)
- `WORKTREE_RECOVERY_REF_DAYS` sets how long both scripts keep recovery refs in days. Use a positive integer. The [recovery library](lib/worktree-recovery.sh) defaults to 90 days. Worktree refs survive at least 30 days even if the archive directory moves. An archive still present protects its ref until the archive expires.
- `WORKTREE_ARCHIVED_REGENERABLE` (default empty): names of ignored folders, separated by spaces, that do not hold a worktree but still go into its archive
- `WORKTREE_PRUNE_GONE_BRANCHES` (default `0`): set to `1` to run [`prune-gone-branches.sh`](prune-gone-branches.sh) across discovered canonical repos after reaping worktrees (forwards `--dry-run` and uses `--merged-pr-proof` unless `--no-pr-proof` or rate-limited)
- `WORKTREE_PRUNE_GONE_REPO_ROOTS` adds comma-separated roots to search for canonical repos up to three levels deep. Repeat `--prune-repo-root DIR` to add roots on the command line.
- `WORKTREE_PRUNE_GONE_REPOS` adds comma-separated repository directories. Repeat `--prune-repo-dir DIR` to add individual repos, including paths that contain a comma.
- `WORKTREE_RETIRED_CLONES_ROOT` (default empty): the ghq root whose [retired clones](#retired-clones) to clean up
- `WORKTREE_REAP_EXTENSION` (default empty): the [extension script](#extension-script)

Idle window is configured via CLI flag `--idle-minutes N` (default `120`).

## Extension script

`WORKTREE_REAP_EXTENSION` names one bash script that adds behavior this component does not
own. The reaper calls it with one of these argument lists:

- `check <worktree>`, once every other check allows the removal. Exit 0 allows it, and
  standard output becomes a note in the dry run. Exit 1 with `<reason><TAB><detail>` on standard
  output keeps the worktree. Any other exit status keeps it too, as `extension-failed`.
- `removed <worktree> <removed|husk>`, after a removal. `husk` means that the folder is still there.
- `finish [--dry-run] <root>...`, once at the end. A failure makes the run fail.

The script can keep a worktree, but it cannot get one removed that the reaper keeps. When the
variable names no file, the reaper exits 2 and removes nothing.

## Copies

The source-control plugin in
[claude-code-plugins](https://github.com/melodic-software/claude-code-plugins) ships these files
and [fetches](../shared-files/README.md) them from here. `lib/yaml-subset.awk` is a copy of
`components/lefthook/lib/yaml-subset.awk`, kept byte-identical here for the self-contained archive
layout below. Behavior that only the plugin needs belongs in
its own extension script. Every script finds its helpers relative to its own folder.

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

`components/worktree-reap/` contains `worktree-reap.sh`, its direct helper scripts
(`landed-work.sh`, `prune-gone-branches.sh`, `worktree-claim.sh`, `worktree-held-files.sh`,
`worktree-include.sh`, `worktree-root-resolve.sh`, `worktree-root-legacy.sh`), and `lib/` so
scheduled jobs can extract the component cleanly via
`git archive refs/remotes/origin/main -- components/worktree-reap`.
