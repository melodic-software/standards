# Worktree Reap

Deterministic, harness-agnostic git worktree reaper ([`worktree-reap.sh`](worktree-reap.sh))
that removes clean, landed, non-active worktrees while preserving dirty, unlanded, locked,
in-use, or held-file worktrees and writing recovery refs and archives before every removal.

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
- `WORKTREE_STALE_DAYS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_STALE_DAYS`, default `14`)
- `WORKTREE_HELD_RELEASE_DAYS` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_HELD_RELEASE_DAYS`, defaults to `WORKTREE_STALE_DAYS`)
- `WORKTREE_RECOVERY_MAX_ARCHIVE_MIB` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_RECOVERY_MAX_ARCHIVE_MIB`, default `1024`)
- `WORKTREE_RECOVERY_MIN_FREE_PERCENT` (fallback `CLAUDE_PLUGIN_OPTION_WORKTREE_RECOVERY_MIN_FREE_PERCENT`, default `10`)

Idle window is configured via CLI flag `--idle-minutes N` (default `120`).

## Self-contained layout

`components/worktree-reap/` contains `worktree-reap.sh`, its direct helper scripts
(`landed-work.sh`, `worktree-claim.sh`, `worktree-held-files.sh`, `worktree-include.sh`,
`worktree-root-resolve.sh`, `worktree-root-legacy.sh`), and `lib/` so scheduled jobs can
extract the component cleanly via `git archive refs/remotes/origin/main -- components/worktree-reap`.
