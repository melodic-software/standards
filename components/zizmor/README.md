# zizmor

Audit policy for [zizmor](https://docs.zizmor.sh/), the GitHub Actions
security linter. The policy is the root-canonical
[`.github/zizmor.yaml`](../../.github/zizmor.yaml), which is also this
repository's own live config; the sync does not copy it into other
repositories. It sets five rules:

- `dependabot-cooldown` requires a 7-day `cooldown.default-days`, the org floor
  in [dependabot-policy](../dependabot-policy/README.md) (`cooldownDays.patch`),
  which equals zizmor's default.
- `undocumented-permissions` is disabled.
- `concurrency-limits` ignores `on-pull-request-review.yml`.
- `dangerous-triggers` ignores the four synced `workflow_run` callers by file
  name; see [Ignored callers](#ignored-callers). The rule stays on for every
  other workflow.
- `unpinned-uses` enforces
  [ADR-0014](../../docs/adr/0014-pin-actions-of-other-publishers-to-a-commit-and-let-our-own-follow-v1.md):
  `melodic-software/*` may use a readable ref (`ref-pin`), and every other
  publisher, official vendors included, needs a full commit (`hash-pin`).

These rules only relax or repeat zizmor's defaults, so reading this file cannot add a
finding to a repository.

`zizmor` recognizes `.github/workflows/actions.lock`
([workflow lockfiles](https://docs.zizmor.sh/usage/#workflow-lockfiles)) and `parallel:` step blocks
([parallel steps](https://docs.zizmor.sh/usage/#parallel-step))
under this config with no additional overrides. A tag that the lockfile covers is no
`unpinned-uses` finding in a workflow. In a composite action (`action.yml`) it stays one, because
[a lockfile does not cover those](https://docs.zizmor.sh/usage/#workflow-lockfiles). Org-wide lockfile adoption and
workflow authoring conventions live in
[`standards/engineering/github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md).

## Ignored callers

`dangerous-triggers` flags every `workflow_run` trigger, because such a run holds
the base repository's secrets while an outside pull request may have started it.
No ignored caller lets code from outside the repository run:

| Workflow | What stops outside code |
| --- | --- |
| [`on-pull-request-review.yml`](../pr-review/README.md#contract) | The called [`pr-review-resolve-trigger.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/pr-review-resolve-trigger.yml) accepts `workflow_run` completions only for a passing `pull_request` check run in this repository (non-Dependabot trusted authors/org members) or for a Dependabot run in this repository. Its [`resolve-pr-review-trigger`](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/resolve-pr-review-trigger) action checks that again and stops unless the run is for the current head of an open same-repository pull request from a trusted author (or Dependabot with GitHub-verified commits). The caller has no checkout and no `run:` step, and the workflow and its actions come from default branches. It also starts for a merge group, where its only running job writes a commit status and checks out nothing of the pull request. The called [`review-pull-request.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/review-pull-request.yml) checks out that commit to read it: its two review agents get only `Read`, `Grep` and `Glob`. Its spec check also gets `Bash`, but only on trusted same-repository pull requests ([the plan step turns that check off for Dependabot updates](https://github.com/melodic-software/ci-workflows/blob/main/.github/scripts/stage-pr-payloads.mjs)). |
| [`on-pull-request-unblock.yml`](../pr-unblock/README.md#contract) | The called [`unblock-pull-request.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/unblock-pull-request.yml) starts no job for a run that carries no pull request, as a fork's does. It starts on the default branch and [refuses a cross-repository pull request](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/run-automation-core/commands/unblock.ts) before any job checks out its head. |
| [`on-red-main-recovery.yml`](../red-main-recovery/README.md#contract) | The caller starts only for a run on a branch named `main`. The first job of the called [`recover-red-main.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/recover-red-main.yml), which has no permissions and no checkout, accepts only a verified manual run or a `push` or `schedule` run, none of which a pull request can start, and every other job depends on it. The workflow checks out only the default branch. |
| [`on-work-implement.yml`](../work-implement/README.md#contract) | The caller restricts `workflow_run` to `PR Require Checks` on `branches: [main]` and passes `trusted-workflow-run-path`, `trusted-workflow-run-job`, and the label `run:implement` to [`verify-trigger.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/verify-trigger.yml) before [`implement-work-item.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/implement-work-item.yml) runs. The called workflow operates only on the default branch and never checks out untrusted fork code. |

`unblock-pull-request.yml` does check out the head of a same-repository pull
request, whose author can already push here, and an agent may run commands on it.
That [agent job](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/_execute-agent.yml)
holds model credentials and a `contents: read` token; a separate job pushes the
fix. The agent never takes a Dependabot pull request.

Both sources argue against the trigger of `on-pull-request-review.yml`:

- GitHub's [secure use reference](https://docs.github.com/en/actions/reference/security/secure-use):
  "Avoid using the `pull_request_target` and `workflow_run` workflow triggers with
  untrusted pull requests or code content."
- zizmor's [`dangerous-triggers`](https://docs.zizmor.sh/audits/#dangerous-triggers):
  "Many online resources suggest that `pull_request_target` and other dangerous
  triggers can be used securely by ensuring that the PR's code is not executed, but
  this is not true: an attacker can often find ways to execute code in the context
  of the target repository". It first advises `workflow_call` in place of
  `workflow_run`.

The use is still accepted, for these reasons:

- The review waits for deterministic checks (`PR Require Checks`) to succeed before spending AI review tokens, and [Dependabot's own `pull_request` runs get no Actions secrets](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-on-actions).
  A `workflow_call` runs inside that same run. For this separation GitHub's page
  says that "`workflow_run` is a better trigger" than `pull_request_target`.
- Nobody outside can supply the commit: fork pull requests are refused, every
  accepted non-Dependabot pull request belongs to a trusted author or org member
  on a branch of the same repository, and Dependabot commits are verified by
  GitHub.
- No step of the caller reads the commit. The review reads it with agents that
  cannot write or start a program, and the spec check, which could, is off for
  Dependabot updates and runs only on trusted same-repository pull requests.

That this is enough is judgment. Text of an updated package can still mislead a
review agent into a wrong pass.

The ignore matches by file name, so it covers every file with a name from the table,
in any repository. Recheck the table before adding a trigger to any of these files or
relaxing a condition.

To retire a caller, keep its ignore entry: a repository has the file until its sync pull request merges.
Once the fleet audit reports that no sync target has it, delete the entry and its name under
`retiredWorkflowRunCallers` in [`dest-paths.json`](../../distribution/dest-paths.json).

## Discovery

zizmor reads the file without a `--config` flag: per its
[configuration docs](https://docs.zizmor.sh/configuration/), directory discovery
starts and ends at the Git repository root and tries `.github/zizmor.yml` first.
A `--config` flag or `ZIZMOR_CONFIG` replaces local discovery, so a consumer
that sets either does not read this file.

## Defaults, extensions and overrides

A repository keeps no copy. The `ci-workflows` `run-checks` reusable
and a local check-cmd pass this file with `--config` when the repository has
none of its own. zizmor loads only one config file when `--config` is passed
([configuration docs](https://docs.zizmor.sh/configuration/#discovery)), with no include or merge.

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | this file |
| Overlay | a `.github/zizmor.yaml` (or `.yml`, or root `zizmor.yaml`/`.yml`) that sets only `ignore` lists under `dangerous-triggers` or `github-app` | this file plus those ignores, merged by the `ci-workflows` [`merge-config.mjs`](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/resolve-zizmor-config/merge-config.mjs) before zizmor runs; on a pull request the reusable reads it from the base commit |
| Complete override | the same file, declaring `unpinned-uses` or `dependabot-cooldown` | in the reusable, that file alone, so it restates every block above; with a `.github/zizmor-local.yaml` overlay beside it, this file plus that overlay instead; on a pull request the reusable reads it from the base commit |

Any other single-rule change still needs a complete override. Do not use a
`# zizmor: ignore[<audit>]` comment: the `zero-workflow-comments`
[ratchet](../policy-ratchets/README.md#rules) rejects it in workflow and action
files.

The local check-cmd takes this file from origin's default branch, as last fetched
in the standards clone (`STANDARDS_DIR`, else
`<ghq root>/github.com/melodic-software/standards`). Without `--config`, zizmor
finds no config in a repository that keeps no copy and audits under its own
defaults, which flag every first-party `@main` ref.

## Fleet sweep

Each repository's `CI Status` audits its own pull requests. The scheduled
[`maintenance-audit-fleet`](../../.github/workflows/maintenance-audit-fleet.yml)
workflow also runs four checks on every non-archived `melodic-software`
repository's default branch: zizmor and action pins against this file,
[nested actions](#nested-actions), and `.github/dependabot.yml` against the
[Dependabot policy](../dependabot-policy/README.md). This catches a ref that
merged without that check and re-runs the online-only audits
(`impostor-commit`, `known-vulnerable-actions`, `ref-confusion`) on a pull
request that merged while the GitHub API was out. Every day,
[`planted-actions.test.ts`](../../.github/capabilities/fleet-audit/planted-actions.test.ts) proves
against the live API that an action with a published advisory is reported.

A scheduled run skips each repository that passed at its current head. A manual
dispatch, a Sunday (UTC) run, and the first run after a file in
`AUDIT_CONFIG_FILES` in
[`audit-fleet.ts`](../../.github/capabilities/fleet-audit/audit-fleet.ts) or the
`ci-workflows` `merge-config.mjs` changes audit all of them.
The selected repositories run in at most two `Audit` batches. Each clone has
depth 1 with only the root files and `.github`.

Private repositories run every day in a job of their own, `Audit Private
Repositories`, because the log, the outputs and the artifacts of this
repository are public. It captures everything the checks print, puts the
findings of a repository in one issue there and shows only counts in the log.
It closes the issue once the repository passes. Its list is every sync target
that GitHub does not show as public; `File Issues` fails when the App
installation has a private repository that is no sync target.

The `ci-workflows`
[`zizmor` action](https://github.com/melodic-software/ci-workflows/tree/main/.github/actions/zizmor)
installs the verified binary, and
[`audit-fleet.ts`](../../.github/capabilities/fleet-audit/audit-fleet.ts) runs
it, with the online audits on and the job's own `github.token`, over the root
`action.yml` and `.github`, whichever holds an input. The config is this file
merged with the `dangerous-triggers` and `github-app` ignores the repository
declares. The workflow checks out the merge script from `ci-workflows` `main`;
for a local run of `audit-fleet.ts` or its tests, set `CI_WORKFLOWS_DIR` to a
`ci-workflows` checkout outside this repository, where Biome does not read it.
[`sweep.sh`](sweep.sh) runs the same binary (`ZIZMOR`) offline over the same
checkout with ignore comments disabled, keeping only `unpinned-uses` findings, one `UNPINNED:` line
per ref, and once more over the files of the called actions. Composite actions outside `.github` and the repository root are not
read. `sweep.test.sh` covers the script.

When any check reports a finding for a public repository, the `File Issues` job runs
[`file-issues.mjs`](file-issues.mjs) to open
one issue in that repository, or reopen and update the one it opened before
(found by its App author and leading hidden body marker), linking the failing job. Its App
token holds `issues: write` on the flagged repositories only. A clone, token,
or tool error (`zizmor` or `sweep.sh` fails without reporting a finding, or the
Dependabot analyzer also fails on `standards` itself) fails the run without an
issue, and a flagged repository outside the App installation gets an error line
instead.

### Nested actions

A SHA pins only the action it names. Neither zizmor nor pinact reads the actions
that this action uses in turn, and a tag there can still move.
[`nested-actions.ts`](../../.github/capabilities/fleet-audit/nested-actions.ts) reads
each action and reusable workflow that a repository calls, at the called ref, with one
GitHub GraphQL query per file. `sweep.sh` then checks the files against the same
`unpinned-uses` rule. So `melodic-software/*` may use the tag `v1` there too, and a nested
action of any other publisher needs a full SHA.

The check goes one level down. A Docker image that an action names under
`runs.image` is not checked. A called action that cannot be read fails the run without an
issue, because its nested actions are unknown. The same goes for a file that is not a valid
action or workflow.

## Verification

`zizmor.test.sh` runs zizmor against a scratch repository holding the config
and `fixtures/`. A first-party reusable and a first-party composite action on `@main` and `@v1`, a
GitHub action and a third-party action pinned to a commit, and a Dependabot file with a 7-day cooldown audit
clean whether the input is `.`, `.github` or `.github/workflows`. So do the four
synced ignored callers, while the same trigger in another file fails. A vendor or third-party
tag (`fixtures/bad/`) fails unless `actions.lock` covers it, and inside a composite action it fails
even then. A 3-day cooldown fails too. A configless control run
flags the first-party refs and these four callers; it fails once
zizmor's defaults change, which is the trigger to recheck this policy.

[`planted-actions.test.ts`](../../.github/capabilities/fleet-audit/planted-actions.test.ts)
plants an action version with a published advisory and a called action with a nested tag.
The audit reports both, and neither once the version is fixed or the tag is a full SHA. The
advisory case asks GitHub, so it needs a token in `PUBLIC_TOKEN`.
