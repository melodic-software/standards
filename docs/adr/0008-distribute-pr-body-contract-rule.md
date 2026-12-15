# Distribute a PR-body contract rule and automate convention lockstep

- Status: accepted
- Superseded (partially): Decision 1 was retired on 2026-11-27 by [Revisited 2026-11-27](#revisited-2026-11-27-1128-retire-the-distributed-pr-body-contract-rule); Decision 2 stands as amended by the revisits below, and Decision 3 stands
- Date: 2026-09-01

## Context

First pull requests kept failing the fleet's required `pr-issue-linkage` check
because drafting-side copies of the PR-body convention drifted from the gate:
consumer `.claude/source-control.md` keys lagged the four-section contract
(ci-workflows#514, claude-code-plugins#3205), and codex-plugins pinned a
v0.9.1 gate enforcing an older contract entirely. The convention already has a
canonical machine-readable record here (`components/pr-convention-policy/policy.json`,
ADR-0003), but lockstep between it and the other copies — the ci-workflows
reusable, the source-control plugin's PreToolUse validator, the org `.github`
PR template — was documented discipline only (failure #393), and sessions
running without the plugin fleet ("unhobbled") had no repo-tracked signal at
all: skills, hooks, and templates never reach a bare `gh pr create`.

ADR-0005 retired distributing the pr-convention-policy component because the
vendored copies had zero readers, and reserved any future consumer-side need
for a new adoption decision. This is that decision — with a reader this time:
the always-loaded `.claude/rules/` layer, the one surface every Claude session
in a gate repo loads regardless of installed plugins.

## Decision

1. Distribute a small always-loaded rule, `.claude/rules/pr-body-contract.md`,
   through `sync-manifest.yml` to all nine non-standards gate callers; this
   repository's own copy is the component source (the actionlint
   source-doubles-as-live-config pattern).
2. Automate lockstep: `components/pr-convention-policy/lockstep-drift.mjs`
   runs in its own CI lane (`pr-convention-lockstep`), diffing the section
   lists, closing keywords, and no-issue markers of the gate reusable, the
   plugin hook validator, the org PR template, and the rules file against
   `policy.json` — and dereferencing every gate caller's pinned SHA to
   validate the contract of the reusable at that pin, the drift class no
   source-copy diff can see. Fetch failures fail the lane; nothing skips.
3. The gate reusable stays hardcoded and SHA-pinned; enforcement never reads
   remote policy at runtime (a policy edit must not mutate any repository's
   merge gate without an explicit pin bump).

## Consequences

- A convention change is now one edit to `policy.json` plus the lockstep lane
  turning red until every copy and every caller pin catches up — drift is loud
  instead of discovered by failing first PRs.
- Sessions with no plugins installed still see the contract before creating a
  PR.
- The lockstep lane is deliberately non-hermetic (live fetches of public
  repos); it lives in its own job so the hermetic component lane stays
  hermetic, and a network outage reads as a distinct `fetch-error`, never a
  silent pass.
- Per-repo `pr_body_required_sections` values are not fleet-checked: a single
  repository's re-drift surfaces immediately as that repository's own next
  first-PR failure and is cheap to fix, while caller pins — where divergence
  hid for months — are checked on every run.

## Revisited 2026-10-06 (#641)

The driver above changed: the `check-contract` step inside `ci-status` now fails
only on the title and the `do-not-merge` label, and a body missing its closing
keyword or a section draws an advisory comment and the `needs-issue-linkage`
label instead of a failed check. Decision 1 stands with a narrower rule: the
file stays always-loaded and distributed, trimmed to the gating facts, the
body contract in one compact line, and a pointer to the PR template. A
plugin-less session drafting with a bare `gh pr create --body` still sees no
template, and the lockstep check still needs the contract named in the rule.

Rejected: loading the rule only at PR time (nothing in the rules layer fires
on `gh pr create`, so plugin-less sessions would lose the signal), and retiring
it in favor of templates and plugin guidance (`--body` skips the template, and
the body contract is still the expected standard, so the advisory comment and
label would return as noise). Decisions 2 and 3 are unchanged.

## Revisited 2026-10-06 (#647): rules the reusable pins predate

`policy.json` now also records the non-closing `Refs:`/`Relates to:` markers
(`nonClosingMarkers`) and the negated-closer rule (`negatedClosers`). The
lockstep check holds the live composite, every composite pin, and the hook to
both, so the Consequences entry above (the lane stays red until every copy and
every caller pin catches up) still holds for them. It has one exception: a pin
of the `pr-issue-linkage.yml` reusable is checked for sections, closing
keywords, and no-issue markers only. That reusable gained the two rules late
(ci-workflows#544) in JavaScript the check has no extractor for. The reusable
was deleted from ci-workflows `main`, so it serves only repositories that have
not yet moved to the composite, and the composite has carried both rules at
every pin since v0.20.0. A repository's move to the composite brings it under
the full check.

The same change runs the composite's analyzer and the hook on sample bodies and
blocks on any verdict the policy does not predict. Its rollout evidence, and why
it needs no report-only period, is recorded in the component README's
[Rollout](../../components/pr-convention-policy/README.md#rollout) section.

## Revisited 2026-10-08: caller pins move to a main-only audit

Five gate callers are private, so the pin scan needs the standards-sync App
token, and that App's key now lives only in the `standards-sync` environment,
which a pull-request run cannot enter. Decision 2 is split in two. The copy
check (the live composite, the hook, the org template and the rules file, all
public) still runs on every pull request, as the `check-pr-convention-copies`
job. The pin scan runs in `maintenance-audit-pr-convention-pins.yml` on a push
to `main` that touches the component, weekly, and on dispatch, and fails that
run on drift. So a policy change no longer turns its own pull request red for a
stale pin: the pin drift shows on the merge commit's audit run instead.

## Revisited 2026-11-22: the prose copies are generated

The rule file and the org PR template were hand-kept copies the copy check
compared to `policy.json`. Both are now generated from it by
`components/pr-convention-policy/contract-docs.mjs`, with a third output, the
harness-neutral filing guide the `filing-guide` component syncs to
`docs/standards/filing-prs-and-issues.md` in every sync target, for agents
that do not load `.claude/rules/`. The template joins the sync as the `pr-template` component,
and the copy check now requires the live template to equal the generated bytes,
on the pull request's branch or in a recent version on `main`, so neither a
template change nor a pull request opened before its sync lands goes red.
Decision 3 is unchanged: nothing reads `policy.json` at run time, and
ADR-0005's retirement of its distribution stands.

## Revisited 2026-11-27 (#1128): retire the distributed PR-body contract rule

Decision 1 is retired. This revisit overrides the
[2026-10-06 (#641) rejection](#revisited-2026-10-06-641) of retirement and
supersedes the [Consequences](#consequences) line stating that plugin-less
sessions see the contract before creating a pull request.

The owner's standards-by-pointer direction
([melodic-software/architecture#241](https://github.com/melodic-software/architecture/pull/241),
2026-11-24) moved org prose to pointers with organization standards as fallback,
and #1135 retired the synced `filing-guide` component so consumers read
`standards/process/filing-prs-and-issues.md` from this repository's `main`
through `standards/README.md`.

The residual gap for a plugin-less session drafting with a bare
`gh pr create --body` is explicitly accepted on empirical grounds:

- Across recent `needs-issue-linkage` pull requests, body-contract misses still
  occurred repeatedly in repositories that already carried
  `.claude/rules/pr-body-contract.md` (`dotfiles`, `provisioning`,
  `ci-workflows`, `claude-code-account-rotation`, `ci-runner`, `.github`),
  showing that the always-loaded rule did not prevent misses across harnesses.
- An unscoped `.claude/rules/` file consumes up-front context on every Claude
  Code session regardless of whether it opens a pull request, and reaches no
  other harness (Cursor and other tools read `AGENTS.md`).
- Hard merge gates (Conventional Commits title and `do-not-merge`) remain
  enforced by `check-contract`; body-contract misses remain advisory and are
  surfaced immediately after PR open by `check-contract`'s comment and
  `needs-issue-linkage` label; default drafts still load the org
  `PULL_REQUEST_TEMPLATE.md`; and org-layer readers resolve
  `standards/process/filing-prs-and-issues.md` through `standards/README.md`.

Changes and consumer impact:

- `pr-body-contract-rule` is removed from `distribution/sync-manifest.yml` and
  `.claude/rules/pr-body-contract.md` is deleted here; consumers delete their
  copies in repo-local follow-up pull requests because deselection never
  deletes.
- Verified consumer references cited in #1128 on `melodic-software/claude-code-plugins`
  `main`: `.github/scripts/work-resolve-issue/report-outcome.mjs` no longer
  mentions `pr-body-contract`, and `.github/workflows/pr-check-managed-files-hosted.yml`
  delegates to `melodic-software/ci-workflows/.github/actions/check-managed-files@main`
  with `standards-ref: main` (no static path list), so once this change merges
  the managed-files guard stops treating `.claude/rules/pr-body-contract.md` as
  managed and will not block consumer deletion PRs.
- `components/pr-convention-policy/contract-docs.mjs` now generates two files
  (`PULL_REQUEST_TEMPLATE.md` and `standards/process/filing-prs-and-issues.md`),
  and `lockstep-drift.mjs` checks the gate composite, the hook validator, and
  the org PR template.

Rejected: keeping `.claude/rules/pr-body-contract.md` synced as a short URL
pointer (retains Claude-only sync coupling across nine targets and always-loaded
context overhead on every session without closing the cross-harness gap).
Decisions 2 and 3 stand unchanged.
