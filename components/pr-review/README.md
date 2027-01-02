# PR review callers

These sync-managed callers delegate trigger resolution and pull-request review to `melodic-software/ci-workflows`.

## Ownership and delivery

Rendered from [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`):

| Manifest component | Source | Destination |
| --- | --- | --- |
| `pr-review-caller` | `on-pull-request-review.yml` | `.github/workflows/on-pull-request-review.yml` |
| *(repo-local)* | `.github/workflows/on-pull-request-review.yml` | |
| `pr-approving-review-caller` | `on-pull-request-review-approving-review.yml` | `.github/workflows/on-pull-request-review.yml`, mapped with `dest-overrides` |
| `pr-approving-review-caller` | `on-review-submitted.yml` | `.github/workflows/on-review-submitted.yml` |

A repository gets one of the two components. Only `pr-pipeline-sandbox` gets [`pr-approving-review-caller`](#approving-reviews); every other repository gets the same file. Where no ruleset requires the status, it only informs, and its job costs a short run on a light runner.

## Contract

- Triggers on `workflow_run` (`workflows: [PR Require Checks]`, `types: [completed]`) without a branch filter: `main` stays eligible, so pull requests from a fork's `main` branch can trigger review, and a merge group gets its status. The resolver filters out non-PR completions.
- Also triggers on `pull_request` (`unlabeled`, so removing an exclusion label can trigger review, `ready_for_review`, so marking a draft ready starts review, and `edited`, so a pull request that moves to the default branch gets its review; each only when the checks have passed) and on `workflow_dispatch` (`pr-number` required, `head-sha` optional defaulting to `""`, `stage` choice defaulting to `all`).
- A single read-only job, `resolve-review-trigger`, calls [`pr-review-resolve-trigger.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/pr-review-resolve-trigger.yml) with `require-checks-for-ready: "true"`. For `pull_request`, only `ready_for_review`, a changed base branch and removal of `needs-human` or `do-not-merge` start the resolver.
- The caller requires the four-job resolver, which checks both lane switches. Each job handles a different trigger.
  - `pull_request` events.
  - `workflow_dispatch` calls on the default branch. The resolver verifies each call using read access to actions and pull requests. Calls on other branches skip review.
  - Non-Dependabot `workflow_run` completions where `event == 'pull_request'` and `conclusion == 'success'`.
  - Dependabot `workflow_run` completions subject to the [Dependabot review rules](#dependabot-updates).
- Both `workflow_run` jobs and the gates for `pull_request` read workflow runs to require passing `PR Require Checks` and skip already-reviewed head SHAs.
- `review-pull-request` depends only on `resolve-review-trigger` and calls `review-pull-request.yml` when the resolver returns `proceed: "true"`. Job-level concurrency starts after trigger filtering so unrelated events never cancel active reviews.
- The review job passes the resolver's `traceparent` in `options-json` and uses `toJSON(... || '')` so missing values serialize as `""`. It forwards `CLAUDE_CODE_OAUTH_TOKEN` and `FALLBACK_CLAUDE_CODE_OAUTH_TOKEN`.
- `report-review-status` calls [`pr-review-report-status.yml`](https://github.com/melodic-software/ci-workflows/blob/main/.github/workflows/pr-review-report-status.yml), which writes the `Pull Request Review` commit status as the lanes App. A repository whose ruleset requires that status merges only after it. Its trigger has no `branches-ignore`, because GitHub asks for a required status on the commit of a merge group again: there the job repeats the status of the queued head commit, and no review starts. The trigger workflow says in its output `report-status` when a status is due although no review starts. It also starts when `needs-human` is added or removed: the status is pending while the label is set, and a review that already passed counts again after the label is gone. Adding the label starts no review. It also runs while `WORKFLOWS_DISABLED` is on, because then no review starts and a required status would block every merge.
- Each call of a long workflow has a matrix with one empty entry, so that the run graph draws the called workflow as one box. The jobs keep their names, permissions and results.
- The caller names the environment `merge-approval` in `options-json`. Where the repository has it with a required reviewer and its rules require the status, a hold that a person may release adds no label. The job `Approve Merge` of the status workflow waits in that environment for [the approval of a reviewer](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments), and the answer becomes the `Pull Request Review` status. After an approval the same workflow starts the merge, where `review-pull-request.yml` reports `merge-after-approval: true`. The next review of the pull request withdraws a waiting request. The label holds the pull request instead if the environment or its reviewer is missing, if the commit already passed, or if its statuses cannot be read.

## Approving reviews

In `pr-pipeline-sandbox` the owner releases a pull request on hold with an [approving review](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/about-pull-request-reviews). Its component `pr-approving-review-caller` differs from `pr-review-caller` in this:

- `On Review Submitted` runs when a review is submitted or dismissed. Its one job has a condition that is never true for this event, so it needs no runner, also while `WORKFLOWS_DISABLED` is on. The run still completes, and [`workflow_run` starts after a run with any conclusion](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run).
- `On Pull Request Review` also starts when `On Review Submitted` completes. It therefore runs on the default branch with the usual secrets, which a run for `pull_request_review` does not always get. The called workflows decide whose review counts; the caller checks nothing about it.
- The caller sets `"approving-review":true` in `options-json` and passes the output `approving-review` of the review job to `pr-review-report-status.yml`. Like `approval-environment`, it passes it only when all stages ran.
- [`On Pull Request Unblock`](../pr-unblock/README.md) is the same file as everywhere. It starts after a failed `On Pull Request Review`, and not after `On Review Submitted`, so one request for changes starts at most one repair.

## When the AI review is down

A missing AI review does not block a merge, and a pull request never looks reviewed if nobody reviewed it. The review is down if a usage limit, a refused login or an outage of the AI provider stops it and the fallback reviewer. It also does not run while it is switched off or workflows are paused.

| Situation | `Pull Request Review` | Next step |
| --- | --- | --- |
| The review is down | success, `NOT reviewed: AI review is down` with the time of the reset if known | [Review locally](#reviewing-locally), then merge. The review comment says so too. |
| The review is down and the change is security-sensitive | pending | The owner approves it in `merge-approval`, or the security review passes after the reset. |
| The review is down and auto-merge is on | pending | Turn auto-merge off and run the job again: nothing merges an unreviewed change by itself. |
| AI reviews are switched off (`PR_REVIEW_DISABLED`) | success, `NOT reviewed: AI reviews are switched off`, also for a security-sensitive change and with auto-merge on | [Review locally](#reviewing-locally), then merge. |
| Workflows are paused (`WORKFLOWS_DISABLED`) | success, `NOT reviewed: workflows are paused`. In private repositories the pause also starts by itself when the Actions budget is used up. | [Review locally](#reviewing-locally), then merge. No job decides whether the change is security-sensitive, so the person or agent that merges does. Turn auto-merge off first. |
| The review is down, and the last review held an earlier commit, the owner rejected it, or the history was rewritten after that review | pending | The owner approves it in `merge-approval`, or the review passes after the reset. |
| The review is down, and the last review of an earlier commit failed | success, and the text adds that the last review failed | Check that the new commit fixes the findings, [review locally](#reviewing-locally), then merge. |
| An earlier review of the same commit failed or holds it | unchanged | Fix the findings or wait for the approval. |

While reviews are switched off or workflows are paused, only the status of the newest commit counts: a new commit also gets past an earlier hold.

A review that crashes or runs into its time limit counts as failed, not as down. An update of Dependabot without a passing review waits for an agent session.

### Reviewing locally

- Run one code review and one security review of the whole diff, in parallel, each in its own fresh subagent that did not write the change. Use the review commands of the tool where it has them; no product is required. Fix what they find, and say in the pull request what was reviewed.
- If the owner told the agent to merge without a review, skip it and merge. For a security-sensitive change the owner must know that the security review did not run; then the agent approves the waiting `merge-approval` request for the owner, and its comment says that an agent gave the approval and what the owner said.

### Turning all AI reviews off

Set the variable `PR_REVIEW_DISABLED` to `true`, for the organization (`gh variable set PR_REVIEW_DISABLED --org melodic-software --visibility all --body true`) or for one repository (`gh variable set PR_REVIEW_DISABLED --repo melodic-software/<name> --body true`, which overrides the organization's). Set it to `false` to turn them on again. A pull request that already waits gets its new status with its next commit, or when `On Pull Request Review` is started by hand for it.

## Starting reviews and checks again

A review that is down ends with `outcome=waiting`. A review is lost if its result could not be published, for example because the review file changed on `main` while it ran: the newest commit then has neither a verdict nor a `Pull Request Review` status. [`PR Review Rerun Refused`](../../.github/workflows/pr-review-rerun-refused.yml) in `standards` starts both again, for every public repository. It also starts missing checks, without which no review starts:

- It looks for refused reviews (those with `outcome=waiting`), lost reviews and missing checks each hour, sets a timer for the reset, and starts the first group in the run that finds the limit over. While reviews run, it looks again after a few minutes and starts the next group. A new refusal stops it until the new reset.
- A review without its own result 60 minutes after its start counts as refused again. A result of any review that started after the last refusal ends the wait before the reset.
- A review counts as lost if its own run for the newest commit ended without success and `PR Require Checks` passed more than 60 minutes ago. A pull request that gets no review, for example one from a fork or with another base branch, has no such run and is left alone. Lost reviews share the group with the refused ones and wait for an active usage limit.
- Checks are missing if the newest commit of a ready pull request is at least 30 minutes old and every `PR Require Checks` run for it skipped all its jobs, for example because GitHub created no run when the draft became ready. The workflow repeats the whole skipped run, once per commit. Checks are also missing if a later skipped run of the same commit, from a push just before the draft became ready, cancelled the real run and no other job than `CI Status` failed in it; the workflow then repeats the cancelled run instead. It leaves alone forks, drafts, merge conflicts, pull requests with a hold label and Dependabot updates whose branch is behind. Missing checks share the group with the reviews and wait for an active usage limit.
- A repeated run keeps the event of the first one, in which the pull request is still a draft. The job `CI` of `PR Require Checks` therefore also runs if `github.run_attempt` is not `1`. In a repository without that condition the repeated run skips every job again, and the workflow reports the pull request as a warning. A run started by [`workflow_dispatch` does not count](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks#checks-from-some-workflow-jobs-are-not-evaluated) for a required check.
- [`settings.json`](../../.github/capabilities/refused-reviews/settings.json) holds the timers, the waits for an unknown reset and the size of a group. The size, `reviewsAtOnce` 4, is an assumption and was not measured: a larger group ends sooner, but costs more refused starts if the limit is not over. Each timer is an environment of `standards` with a wait timer of the same length.
- It reports a review or missing checks that it cannot start, also if GitHub created no run at all, as a warning of its run and goes on with the others. After 10 attempts, or 30 days after the run was created, a person starts the review or pushes a commit; GitHub [repeats a run at most 50 times and for 30 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs).
- Its summary counts the open pull requests and repositories that it read, and names each pull request that it starts with the reason. The run fails and starts nothing if it read none, or if the search returned fewer pull requests than it counted. It also fails if GitHub did not answer for a refused or lost review, but the other reviews still start.
- After a login was replaced, start the workflow by hand with `start-now`.
- It does not start a review that was left out because workflows were paused or reviews were switched off: that commit has a status. Push a commit or start the review by hand.
- It does not read private repositories. There, start `On Pull Request Review` by hand or push a commit.

## Dependabot updates

A `pull_request` run that Dependabot starts gets [no Actions secrets and a read-only token](https://docs.github.com/en/code-security/reference/supply-chain-security/troubleshoot-dependabot/dependabot-on-actions), so it cannot review. Its completed `PR Require Checks` run instead starts this caller through [`workflow_run`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run), on the default branch and with the usual secrets.

- **Which updates:** those whose `PR Require Checks` run succeeded and that the [Dependabot policy](../dependabot-policy/README.md) sends to an AI review. For any other update the run stops after the small `Resolve Dependabot Review` job.
- **How often:** one review per head commit within 24 hours, also when it fails. A review that a usage limit refused does not count, and [`PR Review Rerun Refused`](../../.github/workflows/pr-review-rerun-refused.yml) starts it again after the reset. A repository in which 30 other Dependabot commits got a review in 24 hours gets no automatic review for the next one, and the run says so. Nothing starts that review later: an agent session reviews the update, or a new commit of Dependabot starts one. `run-name` formats `Dependabot review <head SHA>` when `github.event.workflow_run.actor.login == 'dependabot[bot]'` (for both 24-hour rules) and `PR review <head SHA>` for non-Dependabot `workflow_run` and `pull_request` runs (falling back to PR number for `workflow_dispatch`), so clean-pass deduplication and unblock PR resolution match earlier runs for the same head SHA.
- **After the review passes:** the review run itself merges nothing. The [merge run](../../distribution/README.md#dependabot-merges) reads the finished review and its file, and merges only a pass without a finding that a reviewer gave in that run. A verdict comment alone releases nothing.
- **Switch:** the organization variable [`DEPENDABOT_REVIEW_ENABLED`](../configuration-switches/switches.json) is `true`; a repository can override it. Unset means off. While it is off, Dependabot `workflow_run` events skip every job, so the run needs no runner.
- **No review starts** where `AUTOMATION_LANES_ENABLED` or `AUTOMATION_LANES_REPO_ENABLED` is not `true`, or where this caller or a workflow named `PR Require Checks` is missing. The update then waits for an agent session.
