# Performance regression

Compares the time that a command takes before and after a change, and fails when the change makes it slower. [hyperfine](https://github.com/sharkdp/hyperfine) 2 does the timing.

## What it does

- [`compare-times.mjs`](compare-times.mjs) times any command. `--trees` names a folder that holds the two versions as `base` and `change`; `{side}` in the command stands for them. Both run in turn, so load that comes and goes reaches both.

  ```bash
  node compare-times.mjs --trees /tmp/trees 'node {side}/build.mjs'
  ```

- [`time-git-hooks.sh`](time-git-hooks.sh) makes these two folders from two commits of a repository and times a whole `git commit` and `git push`, with every hook that a user waits for. `--hooks-from-tree` is for this repository: each side then runs the hooks of its own commit, not those of `main`.

  ```bash
  bash time-git-hooks.sh /tmp/trees . origin/main HEAD
  ```

## Verdict

A change fails when the median difference of all pairs is above both limits. The numbers are in [`check-defaults.json`](../check-defaults/check-defaults.json) under `performanceRegression`:

| Key | Meaning |
| --- | --- |
| `pairs` | How many times each side runs |
| `maxSlowdownSeconds` | Limit in seconds |
| `maxSlowdownPercent` | Limit in percent of the time before the change |
| `gitHooks` | The Git hooks that `time-git-hooks.sh` times |

A time above the [budget of the timed hook](../check-defaults/README.md#git-hook-budget) prints a notice and does not fail, because a CI runner is not a developer computer. An override in the `automation.json` of `change` replaces the default. The budget has to be checked where people commit.

## What is ours, and why

hyperfine times, repeats, takes turns (`--parameter-list`), resets (`--prepare`) and exports. It has no limit that fails a run. Its `scripts/welch_ttest.py` says whether two means differ, but not by how much, takes no limit, always passes, and does not pair the runs. So the verdict is ours, and so are the two folders for the Git hooks.
