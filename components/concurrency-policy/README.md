# Workflow concurrency policy

Read-only YAML analyzer ensuring every pull-request-triggered workflow (`pull_request` or `pull_request_target`) declares an approved `concurrency` block, at the top level or, for the [review workflow](#review-workflow), on its review job, so superseding pushes cancel stale runs without canceling `push`/`schedule` runs. Not synced: consumers run it from a checkout of `standards` (`STANDARDS_PATH`). Exceptions follow [`concurrency-policy.schema.json`](concurrency-policy.schema.json); security boundaries live in [`THREAT-MODEL.md`](THREAT-MODEL.md).

```sh
npm ci --prefix "$STANDARDS_PATH/components/runner-policy"
npm ci --prefix "$STANDARDS_PATH/components/concurrency-policy"
node "$STANDARDS_PATH/components/concurrency-policy/concurrency-policy.mjs" --root .
```

## Accepted `concurrency` forms

### Canonical group

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true
```

Uses `github.event.pull_request.number` (not fork-controllable `github.head_ref`) so concurrent fork PRs cannot cancel each other, falling back to `github.run_id` on `push`/`schedule`. Expression whitespace and YAML quoting are tolerated; token order is exact.

### Non-canceling required-check workflows

Required-check workflows (`.github/workflows/pr-check-contract.yml`, `.github/workflows/pr-require-checks.yml` and `.github/workflows/pr-verify-branch-origin.yml`) may pair the canonical group with explicit `cancel-in-progress: false` so rapid concurrent pull-request events (such as `opened` followed immediately by a bot `labeled` event) never cancel an in-flight required check suite and deadlock mergeability through GitHub check-suite ID inversion. `pr-verify-branch-origin.yml` runs from an organization ruleset, where GitHub [says not to use `cancel-in-progress`](https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules). Omitting `cancel-in-progress`, using string shorthand, or setting `cancel-in-progress: false` on any other pull-request workflow remains a blocking finding.

### Review workflow

`.github/workflows/on-pull-request-review.yml` declares its concurrency on the `review-pull-request` job, after `resolve-review-trigger` has decided that a review runs. A top-level block would let an event that starts no review, such as the removal of an unrelated label, cancel a running one, although the canonical top-level block still passes. On the job, only one form passes, with the group exactly as written, and the job must list `resolve-review-trigger` in `needs`:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ needs.resolve-review-trigger.outputs.pr-number || github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true
```

If the file has the job `resolve-dependabot-review`, which starts the review of a [Dependabot update](../pr-review/README.md#dependabot-updates), the review job must also list it in `needs`, and the group names it in place of the event:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ needs.resolve-review-trigger.outputs.pr-number || needs.resolve-dependabot-review.outputs.pr-number || github.run_id }}
  cancel-in-progress: true
```

Every other job in that file must run before the review job or after it through `needs`, because nothing cancels a job that stands apart.

### Branched contract-only group

```yaml
concurrency:
  group: >-
    ${{ (github.event.pull_request.head.repo.full_name == github.repository && contains(',labeled:false,unlabeled:false,edited:false,', format(',{0}:{1},', github.event.action, github.event.changes.base != null)))
        && format('ci-contract-{0}-{1}', github.event.pull_request.number, github.run_id)
        || format('{0}-{1}', github.workflow, github.event.pull_request.number || github.run_id) }}
  cancel-in-progress: true
```

Isolates label/edit contract-only runs (`github.run_id`) so they cannot evict or be evicted by pending full runs. The fallback term may be `github.run_id` (no push collapse) or `github.ref` (push burst collapse), reported as informational `concurrency-group-fallback`. Both the compact `contains`/`format` predicate above and the explicit boolean form (`github.event.pull_request.head.repo.full_name == github.repository && (github.event.action == 'labeled' || github.event.action == 'unlabeled' || (github.event.action == 'edited' && !github.event.changes.base))`) are accepted byte-for-byte (whitespace tolerated only at operator joins and `${{ }}`); `fromJSON(...)` predicates are rejected.

### Legacy contract-only `cancel-in-progress`

Repositories not yet on the branched group may use the exact byte-for-byte negation of an accepted contract-only predicate instead of `cancel-in-progress: true` (matching `ci-workflows/.github/actions/ci-status`):

```yaml
cancel-in-progress: ${{ !(github.event.pull_request.head.repo.full_name == github.repository && contains(',labeled:false,unlabeled:false,edited:false,', format(',{0}:{1},', github.event.action, github.event.changes.base != null))) }}
```

## What it checks

Applies to pull-request-triggered workflows only (reusable `workflow_call` and non-PR workflows are out of scope; see [settings a called workflow does not inherit](../github-actions-conventions/README.md#settings-a-called-workflow-does-not-inherit)):

- `concurrency-missing`: no top-level `concurrency` block, or for the review workflow, no accepted block on its review job, or a job outside that job's `needs` chain.
- `concurrency-group-drift`: `group` is neither the canonical nor branched form, or uses an unapproved fallback.
- `concurrency-group-fallback` (`info`, non-blocking): reports group form and fallback term.
- `concurrency-cancel-missing`: `cancel-in-progress` is neither `true`, explicit `false` on a required-check workflow, nor the exact legacy contract-only expression.
- `concurrency-malformed`: `concurrency` is not a string or mapping.
- `concurrency-extra-keys`: block carries keys other than `group` and `cancel-in-progress`.

## Exceptions

Optional `.github/concurrency-policy.json` (`schemaVersion: 1`, keyed by `.github/workflows/<file>.yml`) supports only `reason: "delegated-job-level"` (where the called reusable enforces job-level concurrency and a caller-level group would deadlock) plus required `justification`. An entry that is unused, or whose workflow is not pull-request-triggered or has a top-level block, fails as `exception-inventory-drift`.
