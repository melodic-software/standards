# zizmor

Audit policy for [zizmor](https://docs.zizmor.sh/), the GitHub Actions
security linter. The policy is the root-canonical
[`.github/zizmor.yml`](../../.github/zizmor.yml), which is also this
repository's own live config; the sync does not copy it into other
repositories. It sets two rules:

- `dependabot-cooldown` accepts a 3-day `cooldown.default-days`, the org floor
  in [dependabot-policy](../dependabot-policy/README.md) (`cooldownMinimumDays`),
  below zizmor's default of 7.
- `unpinned-uses` lets first-party and official-vendor refs float on a branch
  or tag (`ref-pin`) and keeps every other ref SHA-pinned (`hash-pin`, zizmor's
  default), moved by Dependabot under the cooldown above. The `ref-pin` owners
  are `melodic-software`; GitHub's `actions`, `github` and `dependabot`;
  Microsoft's `microsoft`, `azure` and `Azure`; Anthropic's `anthropics`; and
  OpenAI's `openai`. zizmor matches owners case-sensitively, so each spelling
  in use has its own entry and any other spelling falls to `hash-pin`. A SHA
  pin also satisfies `ref-pin`. First-party refs use `@main` and vendor refs
  the vendor's major tag (owner decision).

Both rules only relax zizmor's defaults, so reading this file cannot add a
finding to a repository.

`zizmor` 1.33.1+ recognizes `.github/workflows/actions.lock`
([workflow lockfiles](https://docs.zizmor.sh/usage/#workflow-lockfiles), read
2026-11-27) and `parallel:` step blocks
([parallel steps](https://docs.zizmor.sh/usage/#parallel-step), read 2026-11-27)
under this config with no additional overrides. Org-wide lockfile adoption and
workflow authoring conventions live in
[`standards/engineering/github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md).

## Discovery

zizmor reads the file without a `--config` flag. Per its
[configuration docs](https://docs.zizmor.sh/configuration/) (as of 2026-10-29;
recheck when a target bumps zizmor): "If the input is within a Git repository,
`zizmor` performs directory discovery starting (and ending) at the repository
root", and that search tries `.github/zizmor.yml` first. Discovery behavior
"changed significantly in `v1.13.0` and again in `v1.29.0`", so consumers need
zizmor 1.29.0 or newer. A `--config` flag or `ZIZMOR_CONFIG` replaces local
discovery, so a consumer that sets either does not read this file.

## Defaults, extensions and overrides

A repository keeps no copy. The `ci-workflows` `pr-audit-workflows` reusable
and a local check-cmd pass this file with `--config` when the repository has
none of its own. zizmor reads exactly one config: "when a global
configuration file is used no other configuration files are discovered or
loaded" ([configuration docs](https://docs.zizmor.sh/configuration/#discovery),
read 2026-11-24), and it has no include or merge.

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | this file |
| Extension | `# zizmor: ignore[<audit>] <reason>` comments on the flagged lines ([ignoring results](https://docs.zizmor.sh/usage/#ignoring-results)); CI rejects an ignore without a reason ([rule](https://github.com/melodic-software/ci-workflows/blob/main/README.md#actions), the `zizmor` action) | this file, minus those findings; the only way to ignore a composite-action finding |
| Complete override | its own `.github/zizmor.yml` (or `.yaml`, or root `zizmor.yml`/`.yaml`) | that file alone, so it restates both blocks above; on a pull request the reusable reads it from the base commit |

A partial override (changing one rule while inheriting the rest) has no
native mechanism; today it is a complete override.

A local check-cmd matches CI by passing `--config` with this file from the
standards checkout (`STANDARDS_DIR`, else
`<ghq root>/github.com/melodic-software/standards`). Without `--config`, zizmor
finds no config in a repository that keeps no copy and audits under its own
defaults, which flag every first-party `@main` ref.

## Fleet sweep

Each repository's `CI Status` audits its own pull requests. The scheduled
[`maintenance-audit-action-pins`](../../.github/workflows/maintenance-audit-action-pins.yml)
workflow also audits every non-archived `melodic-software` repository's default
branch against this file, which catches a ref that merged without that check
and re-runs the online-only audits (`impostor-commit`,
`known-vulnerable-actions`, `ref-confusion`, `stale-action-refs`) on a pull
request that merged while the GitHub API was out.

One `Audit` job per repository clones it at depth 1 with only the root files
and `.github`; a private repository is cloned with an App token scoped to it
alone. The `ci-workflows`
[`zizmor` action](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/zizmor)
then audits the root `action.yml` and `.github`, whichever holds an input,
under this file with the online audits on, the
job's own `github.token`, and `degraded-fails`, so an API outage fails the job
instead of passing it offline. [`sweep.sh`](sweep.sh) runs the action's
verified binary (`ZIZMOR`) offline over the same checkout with ignore comments
disabled, keeping only `unpinned-uses` findings, one `UNPINNED:` line per ref.
Composite actions outside `.github` and the repository root are not read.
Private repositories outside the standards-sync App installation are visible
to neither token, as in `maintenance-audit-code-review-rules`.
`sweep.test.sh` covers the script.

When either check finds something in a repository, or zizmor runs degraded
(the action's `result` output is `degraded`), the `File Issues` job opens
one issue in that repository, or reopens and updates the one it opened before
(found by title and a hidden body marker), linking the failing job. Its App
token holds `issues: write` on the flagged repositories only. A clone, token or
tool error (`result` is `error`, or `sweep.sh` exits 2) fails the run without
an issue, and a flagged repository outside the App installation gets an error
line instead.

## Verification

`zizmor.test.sh` runs zizmor against a scratch repository holding the config
and `fixtures/`. A first-party reusable and composite action on `@main`, a
GitHub action on a tag, a SHA-pinned third-party action, a tagged action from
each other vendor owner, and a Dependabot file with a 3-day cooldown audit
clean whether the input is `.`, `.github` or `.github/workflows`. A third-party
tag (`fixtures/bad/`) still fails. A configless control run flags the
first-party refs, the vendor tags and the cooldown; it fails once zizmor's
defaults change, which is the trigger to recheck this policy.
