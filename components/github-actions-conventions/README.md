# GitHub Actions naming and structure conventions

Canonical naming and structure rules for Melodic Software GitHub Actions workflow files, workflow `name:` values, job ids, display names, composite actions, activities, and GitHub Apps. Enforced by [`naming-lint.mjs`](naming-lint.mjs) against [`vocabulary.json`](vocabulary.json) ([schema](vocabulary.schema.json)), [`repository-config.schema.json`](repository-config.schema.json), [`ci-status-needs.mjs`](ci-status-needs.mjs), and [`workflow-guardrails.mjs`](workflow-guardrails.mjs). Tests live in [`naming-lint.test.mjs`](naming-lint.test.mjs).

## Workflow files

- Public reusable capabilities: lifecycle-phase-free imperative verb-first `<verb>[-<noun>].yml` (`capabilities` in `vocabulary.json`), restricted to `on: workflow_call` only and disallowing lifecycle phase prefixes.
- Consumer trigger workflows: `<lifecycle-phase>-<function>[-<modifier>].yml` or `on-<event>.yml`. Allowed functions per lifecycle phase live in `vocabulary.json`. Name workflows for purpose, not tool (`pr-scan-dependencies`, not `osv-scanner`).
- Private nested reusable workflows: `_<kebab-case>.yml` (`privateWorkflows.pattern`), triggered only by `workflow_call` and callable only locally via `./` or `$/`.
- Clean Platform Boundary (RFC 9512 §3.3): `.yml` strictly for GitHub platform files (`.github/workflows/*.yml`, `action.yml`, `.github/dependabot.yml`, `.github/ISSUE_TEMPLATE/*.yml`) plus temporary expand-phase exemptions (synced platform workflow/form templates derived from `distribution/sync-manifest.yml`, and the tool, manifest and component configs that `LEGACY_NON_PLATFORM_YML` lists in [`platform-boundary.mjs`](platform-boundary.mjs)) and the two chezmoi sources of the GitHub CLI `config.yml`, which must keep the name of their target; `.yaml` for all non-platform YAML (`.github/zizmor.yaml`, `.github/actionlint.yaml`, composite action helper configs, new `components/**` configs, `docs/conventions/*.yaml`). Composite action `action.yml` and helper `.yaml` configs occupy separate boundary contexts so helpers do not contradict `action.yml`.
- Workflow `name:`: file stem in Title Case, honoring `displayWords` in `vocabulary.json`. Private `_<kebab-case>.yml` reusable workflows accept either `_<Title Case>` (preferred for Actions sidebar distinction) or `<Title Case>`. Reusable workflow callers adopt the reusable's stem in Title Case.

<!-- lifecycle-phases:begin -->
| Lifecycle phase | Purpose |
| --- | --- |
| `intake` | Classify and label incoming issues and requests. |
| `plan` | Turn accepted work into a plan before implementation starts. |
| `work` | Do the work outside a pull request, such as resolving an issue. |
| `pr` | Run on a pull request until it merges. |
| `post-merge` | Check the default branch after a merge. |
| `release` | Tag, publish and deploy. |
| `maintenance` | Scheduled sync, repin, audit, and scan sweeps. |
| `upstream` | Track and take in changes from upstream sources. |
<!-- lifecycle-phases:end -->

## Jobs and check names

GitHub displays checks as `<caller job name or id> / <called job name or id>`:

- Caller job id = full slot name (`pr-review`), a verb-first name (`check-languages`), or the name of the private workflow it calls without its prefix (`ci` calls `_ci.yml`); called job id = engine/unit (`claude`, `check-linux`).
- Other job ids and activity names: kebab-case, verb-first, not starting with a lifecycle phase (exceptions: single-tool jobs keep tool name; review engines use engine name; activities may carry `#<mode>` from `activityGrammar.modes`).
- Job `name:`: Title Case honoring `displayWords` (expressions stay intact).
- Step `name:`: sentence case honoring `properNouns`, acronyms, mixed-case names, and leading lowercase tool/identifier names (backticks and `${{ }}` skipped).
- Gate job: `pr-require-checks.yml` defines `ci-status` (`name: CI Status`), the single required check across repositories, with `if:` declaring `always()` or `!cancelled()`, every non-advisory sibling job in `needs:`, and a `needs.*.result` aggregation step. Advisory-only sibling jobs must be declared in `.github/naming-lint.json` (`repository-config.schema.json`).

## Composite actions

- Single-lane multi-unit action: `.github/actions/<lane>/<unit>/`.
- Flat/shared action: verb-first kebab-case (single-tool wrappers keep tool name).
- Action `name:`: directory name in Title Case.

## Settings a called workflow does not inherit

Set top-level `concurrency` and `defaults.run.shell` in the workflow that owns them; callers do not pass either down to a reusable workflow. See [concurrency-policy](../concurrency-policy/README.md#what-it-checks).

## Renaming a workflow, job or action

Update all coupled sites in the same rollout:

1. **Required checks:** Renaming a required check blocks merges with `mergeStateStatus: BLOCKED`. Keep `CI Status` as the sole required check; renaming it requires dual-reporting, switching the `github-iac` ruleset, then removing the alias.
2. **Workflow contracts:** Add the new reusable path contract in `components/workflow-contracts/policy.json` before consumers switch.
3. **Synced files:** Change the destination in `distribution/sync-manifest.yml` and run `node distribution/dest-paths.mjs write`; the sync deletes the old path.
4. **`workflow_run` triggers:** Update `workflows:` when a triggering workflow's `name:` changes.
5. **Ghost runs:** Delete old deleted-workflow runs after no open branch/PR references the old file.
6. **Action paths:** Update `ci-workflows` `@main` action callers in the same rollout.

## Lane configuration, GitHub Apps, and exemptions

- Structured lane config lives at `docs/conventions/<concern>.yaml` (validated by JSON Schema) beside `docs/conventions/<concern>.md`.
- Org GitHub Apps use literal lowercase kebab-case (`apps` in `vocabulary.json`).
- All workflow exemptions live in `vocabulary.json` (`exemptions`) with reasons, and a `workflow-name` exemption also with its exact `expectedName`; GitHub dynamic workflows need none.

## Rules owned elsewhere

| Rule | Owner |
| --- | --- |
| Workflow lockfiles (`actions.lock`), `uses: $/...`, `parallel:` steps, and artifact/cache conventions | [github-actions-workflows.md](../../standards/engineering/github-actions-workflows.md) |
| Runner role of a job | [Runner selection](../../standards/engineering/github-actions-workflows.md#runner-selection) |
| Reusable workflow approval by path | [workflow-contracts](../workflow-contracts/README.md) |
| The top-level `concurrency` block of pull-request workflows | [concurrency-policy](../concurrency-policy/README.md) |
| Dependabot configuration for Actions and package roots | [dependabot-policy](../dependabot-policy/README.md) |
| Blocking hand edits to sync-managed files | [managed-files-guard](../managed-files-guard/README.md) |

## naming-lint

Read-only analyzer; exit 0 clean, exit 1 blocking findings in `enforcing` mode, exit 2 invalid args/vocabulary/config.

```sh
npm ci --prefix components/github-actions-conventions
node components/github-actions-conventions/naming-lint.mjs --root . --mode enforcing
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--root` | current directory | Repository to check |
| `--mode` | `advisory` | `advisory` warns and exits 0; `enforcing` exits 1 on errors |
| `--format` | `github` if `GITHUB_ACTIONS=true`, else `text` | `github` annotations, `text`, or `json` (`{ mode, ok, findings }`) |
| `--repository` | `$GITHUB_REPOSITORY`, else the `origin` remote of `--root` | `owner/name` for repo-scoped exemptions |
| `--vocabulary` | bundled `vocabulary.json` | Vocabulary path |
| `--config` | `.github/naming-lint.json` (if present) | Repository config declaring `advisoryJobs` |

| Rule | Level | Trigger |
| --- | --- | --- |
| `workflow-filename` | error | Stem violates `<lifecycle-phase>-<function>[-<modifier>]`, `on-<event>`, `capabilities`, or `_<kebab-case>` |
| `workflow-name` | error | Missing or non-Title-Case `name:` (or mismatch with exemption) |
| `workflow-private-cross-repo-call` | error | Cross-repo `uses:` targets a private `/_[^/]+\.ya?ml` workflow |
| `workflow-private-trigger` | error | Private `_<name>.yml` has trigger other than `workflow_call` |
| `yaml-platform-boundary` | error | GitHub platform file uses `.yaml`, non-platform config uses `.yml`, or context mixes extensions |
| `workflow-unparsable` | error | Workflow is not a YAML mapping |
| `gate-ci-status` | error | `pr-require-checks` lacks `ci-status` |
| `gate-ci-status-if` | error | `ci-status` lacks an `if:` expression containing `always()` or `!cancelled()` |
| `gate-ci-status-needs-invalid` | error | `ci-status.needs` is not a job id string or a list of job id strings |
| `gate-ci-status-needs-missing` | error | Non-advisory job in `pr-require-checks` omitted from `ci-status.needs` |
| `gate-ci-status-needs-duplicate` | error | Duplicate job id in `ci-status.needs` |
| `gate-ci-status-needs-unknown` | error | Unknown job id in `ci-status.needs` |
| `gate-ci-status-aggregation` | error | `ci-status` lacks `needs.*.result`, `toJSON(needs)`, or per-job `needs.<id>.result` for every required sibling |
| `gate-ci-status-advisory-drift` | error | Declared `advisoryJobs` entry is missing from workflow or already in `ci-status.needs` |
| `merge-group-push-duplicate` | error | `pr-require-checks.yml` declares both `merge_group` and `push` triggers |
| `merge-group-missing-schedule` | error | `pr-require-checks.yml` declares `merge_group` but no `schedule` with a valid 5-field `cron` (workflows using `push:` on the default branch without `merge_group` do not require `schedule:`) |
| `cache-key-missing-arch` | error | `actions/cache` or `actions/cache/restore` step `with.key` (including nested `parallel:` blocks) omits `${{ runner.arch }}` (excluding pure single-expression passthroughs) |
| `parallel-event-reader` | error | A workflow or composite action runs an `event.json` reader from [`parallelEventReaders`](vocabulary.json) inside a `parallel:` block at any depth. Run it separately until [actions/runner#4641](https://github.com/actions/runner/issues/4641) is fixed. |
| `workflows-switch-missing` | error | A job of an automatic or shared workflow does not stop while the [`WORKFLOWS_DISABLED`](../../standards/engineering/configuration-switch-naming.md) switch is on. A shared workflow (`workflow_call`, name without a leading `_`) checks the switch itself, so its callers don't. A call to a local workflow with a leading `_` passes when each job of that workflow stops. Exempt are the checks that enforce hold labels, so that those labels still block a merge, the review status, which then says that nobody reviewed the change, and the workflows that turn the switch on and off. |
| `workflows-switch-blocks-manual-run` | error | A job cannot run while the switch is on, although a person started the workflow (`workflow_dispatch`). Only the ad hoc agent workflow is exempt, because agent sessions start it unattended. There the switch must stop manual runs too, and `workflows-switch-missing` reports a job that lets them through. |
| `run-graph-columns` | error | The run graph of a workflow that starts on its own has more than three columns, or more than four where an exemption records a reason. See [Readable run graphs](../../standards/engineering/github-actions-workflows.md#readable-run-graphs). |
| `run-graph-record` | warning | Only in `ci-workflows`: a public reusable workflow has another number of columns than [`calledWorkflowColumns`](vocabulary.json) says. Its callers are checked with that number. |
| `job-id-kebab` | error | Non-kebab-case job id |
| `job-id-lifecycle-phase` | warning | Job id starts with a lifecycle phase but is neither a known slot nor the name of the private workflow it calls |
| `job-id-verb-first` | warning | Job id is not verb-first, a listed tool/engine/reserved id, a known slot, or the name of the private workflow it calls |
| `job-name` | `displayNameLevel` | Missing/non-Title-Case job `name:` or `ci-status` not named `CI Status` |
| `step-name` | `displayNameLevel` | Non-sentence-case step name (including inside `parallel:` blocks) |
| `test-matrix-partition` | `partitionNamingLevel` | `test` / `test-*` job uses overloaded `matrix.leg` / `matrix.shard`, non-slug/numeric `matrix.partition`, or omits `matrix.partition` from `name:` |
| `action-directory` | error | Invalid composite action directory name |
| `action-name` | error | Action `name:` is not directory Title Case |
| `action-unparsable` | error | `action.yml` is not a YAML mapping |

Programmatic exports: `checkActivityName`, `checkJobName`, `checkStepName`, `parseSlotName`, `titleCaseName`, `lintRepository`. Consumers run it via `melodic-software/ci-workflows/.github/actions/check-workflow-naming` (`mode: advisory` to roll back).
