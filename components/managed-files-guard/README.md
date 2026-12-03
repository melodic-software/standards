# managed-files-guard caller

Sync-managed caller for the `check-managed-files` composite action in
`melodic-software/ci-workflows`
(`.github/actions/check-managed-files`, ci-workflows#208). The action reads
this repository's `distribution/sync-manifest.yml` at a given ref, resolves
the calling repository's managed destination paths, and fails the pull
request when its diff touches one of them. That failing check is the signal
ADR-0007 assigned to a downstream hand-edit of a managed file
(`docs/adr/0007-keep-the-managed-file-seam-binary.md`): the seam stays
binary, the fix path is always a standards change, and the guard is what
makes a hand-edit visible before the next sync silently reverts it.

Two files, one per `runner-policy` inventory, rendered from one unified
parameterized template in
[`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs)
so they stay identical except for `runs-on`,
the workflow `name:` (each is its destination
[stem in Title Case](../github-actions-conventions/README.md#workflow-files))
and their headers. Neither carries a `paths` filter, so the bytes change only when the
caller itself does:

| Manifest component | Source | Destination | `runs-on` |
| --- | --- | --- | --- |
| `managed-files-guard-caller` | `managed-files-guard.yml` | `.github/workflows/pr-check-managed-files-hosted.yml` | `ubuntu-24.04` |
| `managed-files-guard-fleet-caller` | `managed-files-guard-fleet.yml` | `.github/workflows/pr-check-managed-files.yml` | `melodic-ubuntu-24.04-x64` |

Both carry the same action ref and the same job name, so the check context is
`PR Check Managed Files` on every target. The destinations differ because a
destination has one owning component
([ownership model](../../distribution/README.md#ownership-model)).
The guard caller is the second recorded exception to the rule that workflow callers stay
consumer-owned (`distribution/README.md`), for the same reason as the Claude
review-lane callers: a fleet-wide guard is only a signal if every target runs
the same caller at the same pin, and the sync is the one mechanism that holds
that.

## Rollout: advisory first, one caller per runner inventory

**Advisory soak.** The synced callers' check is not aggregated into any
target's `ci-status` and is not a required context anywhere.
claude-code-plugins sits outside the soak: it runs the same action inside its
own required pipeline and so owns the caller locally (below). The synced
check runs on every pull request (see
"No path filter" below), reports, and blocks nothing. This follows the action's own contract
("advisory-first: wire into ci-status only after a clean soak") and the
enforcement-rollout steps in `docs/component-lifecycle.md`: observe against
the live consumers, classify every finding, then promote per target once the
baseline is understood. Promotion is a per-target decision, taken in that
target's own `ci-status` wiring after its soak is clean; nothing in this
component promotes. The soak and the promotion decisions are operator-owned;
each target's promotion is recorded in its own `ci-status` wiring. Promotion must also decide whether the
action's `dependabot[bot]` actor skip stays: under it, a Dependabot pull
request that edits a managed destination passes the guard rather than reds
it, and the next sync reverts the edit. The callers carry no third-party pin
for such a pull request to bump: the action checks out the consumer itself
(ci-workflows#881).

**Hosted caller.** `managed-files-guard.yml` runs on `ubuntu-24.04`
directly. `runner-policy` admits that shape on a public repository and on a
private repository not enrolled for local CI routing. It is managed for
`melodic-software/.github`, `ci-runner`, and
`claude-code-account-rotation`, all public.
`components/runner-policy/runner-policy.test.mjs` asserts this caller audits
clean under a public hosted-only inventory on each of them.

**Fleet-routed caller.** `managed-files-guard-fleet.yml` runs on the managed
fleet label `melodic-ubuntu-24.04-x64`. It is managed for the private targets
enrolled for local CI routing: `claude-code-proxy`,
`dotfiles`, `github-iac`, `medley`, and `provisioning`. On a routing-enrolled repository,
`runner-policy` requires every eligible read-only job either to name the
managed fleet label or to carry a reviewed hosted exception, so a fixed
`runs-on: ubuntu-24.04` job fails the gate there, and the fleet label is
refused on a public repository. `runner-policy.test.mjs` asserts the sibling
audits clean on each managing target and is refused on a public consumer.
`claude-code-proxy` runs no `runner-policy` gate today, but it is
fleet-enrolled in github-iac and its CI already runs on the fleet label.

The contract test holds the boundary mechanically: a target that manages a
`components/claude-lanes/`-sourced caller must manage the fleet-routed guard
and not the hosted one, and no target manages both.

Deselecting a component never deletes its file ([lifecycle](../../distribution/README.md#lifecycle)). `claude-code-proxy` managed the hosted caller
before the fleet-routed one existed, so its old
`.github/workflows/managed-files-guard.yml` stays until a one-time
claude-code-proxy pull request deletes it. Until then both workflows there
share the name `managed-files-guard` and so one concurrency group, and each
pull request event cancels one of the two runs.

**Locally owned by `ci-workflows`.** ci-workflows hosts the action and
already runs the guard as a job of its own `ci.yml`, through a `./` action
reference that resolves to the commit under test. A synced caller pinned to
an older commit would run the guard twice per pull request, once at each
revision, so ci-workflows carries the component `locally-owned`. Removal
trigger: ci-workflows retiring its in-repo job in favor of the synced caller.

**Locally owned by `claude-code-plugins`.** Its required
`pr-require-checks.yml` pipeline runs the same action at `@main` with
`standards-ref: main` and gates `CI Status` on it, so the synced advisory
caller ran the guard a second time on every pull request event, on a hosted
runner. Removal trigger: that pipeline dropping its in-repo guard job in favor
of the synced caller.

`standards` is the manifest source, not a target, and carries no caller.

## No path filter

Each caller triggers on every `pull_request` (`types` restates GitHub's
documented default: `opened`, `synchronize`, `reopened`) and lets the action
decide. The action resolves this repository's managed destinations from the
manifest at `standards-ref` (`sync-manifest.sh dest-paths`) and checks the
pull request's changed files against them; on a `pull_request` run it reads
those files from the pulls API and clones nothing, so a pull request that
touches no managed file passes after a standards checkout and the manifest
lookup. `distribution/sync-manifest.sh dest-paths` serves default-manifest
lookups from the committed zero-dependency `distribution/dest-paths.json` via
`distribution/dest-paths.mjs` when `distribution/node_modules` is absent, so
`check-managed-files` can skip `npm ci --prefix distribution` on unrelated pull
requests. A repository that is not a manifest target passes as a no-op.

Keep it that way: one file ships byte-identical to every target, so a filter
would have to list the union of every receiving target's destinations, and
any manifest change that adds, moves or drops a destination for any target
would change the caller and re-sync it into every target. The action already
holds the per-target list.

A required check could not take a `paths` filter (a skipped workflow leaves
its check pending); without one, promotion to a required context needs no
trigger change.

## The two refs

**The action ref** is `@main` of ci-workflows: first-party actions float on
`main` ([zizmor `unpinned-uses`](../zizmor/README.md)), so a ci-workflows
change reaches every caller without a pin move or a sync.

**`standards-ref: main`** for the soak, per the action's input contract
("Pin to a full SHA in callers once soak completes"). The guard must read the
manifest that is live for the calling repository: a fixed standards SHA would
stop tracking target-roster and component changes the moment it landed, and
every sync after it would move destinations the guard no longer knew about.
`standards-ref` is a workflow input naming a ref of a different repository,
not a `uses:` reference. Moving it to a SHA is a post-soak decision that then needs its
own advance path (the sync engine's `dest-paths` contract at that SHA is what
the guard executes); do not pin it in this hop.

## Ownership and operation

- **Owner:** the standards repository maintainers (the manifest and the
  Claude lane callers share the same owner); the ci-workflows maintainers own
  the action itself.
- **Acceptance during soak:** across the live consumers, every finding
  is either a real downstream hand-edit of a managed destination (the check
  is doing its job) or a classified defect in the action or manifest; the
  `melodic-standards-sync[bot]` author plus `standards-sync` label exemption
  keeps sync pull requests green, and the action's `dependabot[bot]` actor
  skip passes a Dependabot pull request that edits a managed destination
  (see above). A false red on a sync pull request, or a green on any other
  hand-edit, is a defect to fix upstream before any promotion.
- **Rollback:** move the component to `locally-owned` for a target (the
  next sync stops writing it; the target deletes its copy in its own pull
  request), or remove the component from the manifest to withdraw it
  fleet-wide. Nothing else references the file.
- **Failure behavior:** the action fails closed on an unreadable diff or an
  unresolvable manifest, no-ops when the repository is not a manifest target,
  and needs only `contents: read` (the action checks out the consumer with
  full history and standards beside it, both with the job's ambient token
  and `persist-credentials: false`) and
  `pull-requests: read` (the action lists the pull request's commits to
  skip pull requests whose every commit is Dependabot's).
- **No caller checkout.** The action checks out the consumer repository
  itself (ci-workflows#881), so each file is one step and carries no
  third-party action pin for a consumer's Dependabot to bump. The
  `actions/checkout` ref lives in the action.

## Verification

`managed-files-guard.test.sh` asserts, against the parsed YAML of each file:
the `pull_request` trigger with the default `types` and no `paths` filter;
`contents: read` and `pull-requests: read` as the whole grant; the
canonical `concurrency-policy` block and nothing else in it; one job on its
literal label with a 10-minute timeout, calling no reusable workflow; one
step, the action at `@main`; and `standards-ref: main`. It asserts the two files carry the same
action ref and differ only in comments, the workflow name and `runs-on`. It
checks that the engine lists `dest-paths` for every target, as the action
runs it, then the manifest wiring (destination paths, fleet-routed targets on the fleet-routed
caller only, no target on both, ci-workflows `locally-owned`, every target
accounted for) and materializes each managing target through the real engine, asserting byte-identity at the
destination and, when `actionlint` is on PATH, a clean lint there.
