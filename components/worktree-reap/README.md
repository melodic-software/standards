# Worktree Reap

Deterministic, harness-agnostic git worktree reaper ([`worktree-reap.sh`](worktree-reap.sh))
that removes clean, landed, non-active worktrees while preserving dirty, unlanded, locked,
in-use, or held-file worktrees and writing recovery refs and archives before every removal.

Discovery scans both depth-1 (`<root>/<worktree>`) and depth-2 (`<root>/<repo>/<worktree>`)
layouts under each configured root and removes local branches when git considers them merged
or when `landed-work.sh` proved their commits landed and a recovery ref was written at HEAD.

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
- `WORKTREE_ARCHIVED_REGENERABLE` (default empty): names of ignored folders, separated by spaces, that do not hold a worktree but still go into its archive
- `WORKTREE_PRUNE_GONE_BRANCHES` (default `0`): set to `1` to run [`prune-gone-branches.sh`](prune-gone-branches.sh) across discovered canonical repos after reaping worktrees (forwards `--dry-run` and uses `--merged-pr-proof` unless `--no-pr-proof` or rate-limited)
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
[claude-code-plugins](https://github.com/melodic-software/claude-code-plugins) ships these files.
The [sync](../../distribution/README.md) writes the ones that the component `worktree-reap` lists in
[`sync-manifest.yml`](../../distribution/sync-manifest.yml) (including `lib/gh.sh` and
`lib/worktree-root-resolve.sh`), so change them here and list a new file there. `lib/yaml-subset.awk`
is synced from `components/lefthook/lib/yaml-subset.awk` via `lefthook-lib` and kept byte-identical
here for the self-contained archive layout below. Behavior that only the plugin needs belongs in
its own extension script. Every script finds its helpers relative to its own folder.

## Pruning `[gone]` local branches

[`prune-gone-branches.sh`](prune-gone-branches.sh) is a standalone, fail-closed pruner for
non-checked-out local branches whose upstream tracking ref is `[gone]` (skipping `main`, `master`,
`HEAD`, and the resolved `origin/HEAD` default branch). Each candidate must prove landed against the
resolved base (`--base`, `origin/HEAD`, `origin/main`, or `origin/master`) via offline checks
(`ancestor`, `tree-equal`, `patch-id`) or optional `--merged-pr-proof` GraphQL OID proof via
`lib/gh.sh` before atomic CAS deletion (`git update-ref -d refs/heads/<branch> <tip>`).

```bash
bash components/worktree-reap/prune-gone-branches.sh --roots ~/repos --dry-run --merged-pr-proof
bash components/worktree-reap/prune-gone-branches.sh --repo-dir /path/to/repo --merged-pr-proof
```

## Self-contained layout

`components/worktree-reap/` contains `worktree-reap.sh`, its direct helper scripts
(`landed-work.sh`, `prune-gone-branches.sh`, `worktree-claim.sh`, `worktree-held-files.sh`,
`worktree-include.sh`, `worktree-root-resolve.sh`, `worktree-root-legacy.sh`), and `lib/` so
scheduled jobs can extract the component cleanly via
`git archive refs/remotes/origin/main -- components/worktree-reap`.
