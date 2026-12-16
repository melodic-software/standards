# lychee-online callers

Sync-managed callers for the weekly online link check, targeting the `ci-workflows`
reusable `.github/workflows/check-links-online.yml` (expanding alongside the
transitional `.github/workflows/maintenance-check-links-online.yml` caller until
target repositories cut over in Stage 3C). The reusable
runs lychee with the network on over the
target's Markdown with this repository's root
[`lychee.toml`](../lychee/README.md#defaults-extensions-and-overrides), the
target's own `lychee.toml` merged over it when it has one, plus the
target's own `.lycheeignore`, writes the report to the job summary, fails red on a
broken link, and holds only the `GITHUB_TOKEN`. A 429, a 5xx or a timeout does
not fail the run ([status handling](../lychee/README.md#status-handling-and-fragment-remaps)
says why).
It opens no issue and posts no comment, and it is not part of any `ci-status`.

## Opt-in

Two switches, each with one job:

- **Delivery**: a target gets a caller only when it manages its own
  `lychee-online-<repo>` component. The cron is the one value that differs
  per target, and the manifest has no per-target values or transforms
  (`distribution/README.md`), so each target has its own source file under
  `targets/`. The canonical destination is
  `.github/workflows/check-links-online.yml` (with
  `.github/workflows/maintenance-check-links-online.yml` retained for active
  callers until Stage 3C completes cutover), whose
  [stem in Title Case](../github-actions-conventions/README.md#workflow-files)
  is the workflow `name:`. A destination has one owning component
  ([ownership model](../../distribution/README.md#ownership-model)), so a
  second target cannot ship that path: opting
  one in needs another way to vary the cron first.
- **Schedule**: the org custom property `link-check-online` (`true_false`, no
  default; unset means off). The reusable reads it on a `schedule` run and
  skips unless it is `true`. A `workflow_dispatch` run always checks.

Only `claude-code-plugins` can opt in today, because of the one-path limit
under Delivery. Once a dispatched run passes (or fails only on `man7.org`), set
the `link-check-online` property to `true`. A repository whose property is unset gets no scheduled
online run even if it carries a caller.

## Cron slots

One target holds a slot today. Once a second target can ship a caller, each
picks a minute and a weekday no other target uses, so targets do not hit the
same hosts at once.

| Target | Cron (UTC) | Source |
| --- | --- | --- |
| `claude-code-plugins` | `37 11 * * 2` (Tuesday 11:37) | `targets/claude-code-plugins.yml` |

## Pin

The caller references the first-party reusable at `@main`, and
`components/runner-policy/policy.json` carries its path-keyed
`approvedReusableWorkflowContracts` entry, since `claude-code-plugins` runs the
runner-policy gate. When the reusable's `workflow_call` inputs, secrets or
permissions change on ci-workflows `main`, update that contract's
`allowedInputs`, `allowedSecrets` and `minimumCallerPermissions` and run
`node --test components/runner-policy/runner-policy.test.mjs`.

## Exceptions

Exact-URL `.lycheeignore` entries in the target, each with a dated reason,
only for pages proven alive that block the checker; shared ones go in this
repository's root `lychee.toml`.
