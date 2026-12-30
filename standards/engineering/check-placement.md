# Check placement

Where an automated check (formatter, linter, type check, test, scanner, guard) runs: in the
editor or agent session, in a git hook, or in CI. Place each check by three things: who it must
cover, what it costs, and what its output does to the person or agent reading it. Where the full
test suite of a change runs is [one separate rule](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-lifecycle).

## The rules

1. **Cover every author with git hooks and CI.** An editor or agent-session hook sees only that
   tool's own edits. A check that must hold for humans, other agents and scripts alike runs in a
   git hook, and CI re-runs it (rule 7).
2. **Use a session hook only to act before a change or to rewrite files.** A blocking guard that
   must stop a tool call, and a formatter that rewrites what the session just edited, belong in the
   session. A check that only reports does not.
3. **Report findings in a git hook or CI, never per edit.** A report fired on every edit judges
   in-between states the author is about to change, and pulls an agent into fixes nobody asked for.
   Rule 4 picks which.
4. **Start at `pre-commit`, and move a check only when it cannot fit.** `pre-commit` checks only the
   staged files and `pre-push` only the pushed changes. Each hook as a whole has the same
   [time budget](https://github.com/melodic-software/standards/blob/main/components/check-defaults/README.md#git-hook-budget) in every repository.
   Measure; never guess. When a hook is over its budget, work in this order:
   1. Find the slowest check and make it faster. First make sure that it reads nothing outside the
      change unless its verdict needs it. Repeat until no further gain is left.
   2. Only then move that check to `pre-push`, which has its own budget of the same size. This is rare.
   3. If it does not fit there either, leave it to CI, and record the measurement. In a private
      repository, where CI can be switched off, `checks.prePrCommand` runs it too.
5. **Block on what the change touched.** A check that can judge lines blocks only on findings in
   changed lines, so an old finding never stops an unrelated commit. A linter that can only judge
   whole files judges each staged file.
6. **Run each report-only check in one local place.** Cosmetic auto-formatters are the explicit
   exception: they may rewrite in the session and run again at `pre-commit` with `stage_fixed: true`,
   before the lint jobs (`pipeline.yaml`). Lefthook stages the formatted files once, after all
   `pre-commit` jobs. Only format jobs rewrite and re-stage files. The lint,
   comment-lint, security and guardrails jobs of the org's
   [lefthook SRP remotes](https://github.com/melodic-software/standards/blob/main/components/lefthook/README.md)
   are strictly check-only and never set `stage_fixed`.
7. **CI never trusts a local pass.** A hook can be missing, skipped or stale on any machine, so CI
   re-runs every check on the change, and a scheduled full-tree run catches what change scoping
   misses. Where [the full test suite runs locally](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-lifecycle),
   do not count on either: the local run may be the only one.
8. **A skipped check says so.** A local skip names the check on stderr and relies on CI, so where
   the full test suite runs locally it is not a pass. An agent commit with a missing tool fails with
   the install command. `SKIP_PLUGIN_GIT_HOOKS` is the one
   environment variable that skips formatter and lint entries installed by a Claude Code plugin.
   It never skips the guardrails content scans, agents are blocked from setting it, and the jobs
   of the standards lefthook remotes do not read it.
9. **Every blocking check records a reason and proves an allowed case.** See
   [Justifying a blocking check](#justifying-a-blocking-check) below.

A new check may start as a warning.
[Enforcement rollout](https://github.com/melodic-software/standards/blob/main/docs/component-lifecycle.md#enforcement-rollout) says when it must
become an error.

## Justifying a blocking check

This rule covers every check that blocks commits, pushes, or pull requests, whether it is a shared
component or a check that one repository writes for itself.

1. **Record the reason.** Next to the check or its rule entry, record why it blocks by linking to
   an authoritative source (vendor documentation or specification), an architecture decision
   record, or an incident or issue. Without a recorded reason, an unresearched ban looks the same
   as an explicit owner decision.
2. **Test an allowed case.** Next to the test for inputs the check must refuse, add an automated
   test for a valid input it must allow. When a rule targets a tool's files or commands, take the
   allowed case from that tool's official documentation.

This requirement is enforced through code review by default rather than a new mechanical check,
because verifying that a linked source supports a rule and that an allowed case reflects real usage
requires reviewer judgment.

## What a failing check says

A finding gives, in this order: the location (path and line); what is wrong; a root-cause fix that
makes this check pass; and, only if one exists, the exception with the condition that allows it. Add
a list of what is not a fix only where people really use a false fix, such as a raised limit.

Test the stated fix, not the words of the message: plant the violation, do what the message says,
and see the check pass.
