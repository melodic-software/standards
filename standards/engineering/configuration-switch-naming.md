# Configuration switch naming

A configuration switch is a value outside the code that turns a behavior on or
off: an environment variable, a CI, organization or repository variable, or a
settings key. Name it so that leaving it unset is always the normal, safe state.
[`naming.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md)
owns names in general; this file owns only on/off switches.

## Rules

- **A switch that turns off a default-on behavior is named `<THING>_DISABLED`.**
  Unset or empty means the default: on. No caller needs a `|| 'true'` fallback,
  and a missing variable never turns the behavior off by accident. Stage opt-outs
  (`PR_TESTS_DISABLED`, `PR_REVIEW_DISABLED`, `PR_REVIEW_STATUS_DISABLED`,
  `SECURITY_REVIEW_DISABLED`), the master switch for GitHub
  Actions (`WORKFLOWS_DISABLED`) and per-provider kill
  switches (`ANTHROPIC_PROVIDER_DISABLED`, `OPENAI_PROVIDER_DISABLED`,
  `GOOGLE_PROVIDER_DISABLED`) follow
  this rule. The one exception is
  `CLAUDE_EVALS_DISABLED` in `ci-workflows`: its review eval workflow runs only
  while it is `"false"`, so unset means evals are stopped.
- **A switch that turns on a default-off or fail-closed behavior is named `<THING>_ENABLED`.**
  Unset, empty, or any value other than `"true"` means off, so the name and
  fail-closed `$0`-spend defaults agree. The organization and repository safety
  brakes (`AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`) and
  metered API key cost gates (`METERED_API_KEYS_ENABLED` — fail-closed `$0`
  default spend across all paid provider API keys; never use `_DISABLED` for
  pay-per-token API credits) follow this rule, and so do capability opt-ins
  (`DEPENDABOT_REVIEW_ENABLED`, `MERGE_QUEUE_SELECTIVE_CI_ENABLED`).
- **Set `AUTOMATION_LANES_REPO_ENABLED` explicitly to `"true"` or `"false"`.**
  Leaving it unset fails closed (`disabled`), just like every other `*_ENABLED`
  switch; setting `"true"` enrolls a repository and setting `"false"` records an
  explicit opt-out rather than relying on absence.
- **Set values as exact lowercase `"true"` or `"false"`.** Every canonical switch
  declares `activationValue: "true"`. Any other value (`"1"`, `"yes"`, empty, or
  unset) leaves the switch in its `unsetState` (`disabled` for fail-closed
  `*_ENABLED` brakes, `enabled` for default-on `*_DISABLED` opt-outs and kill
  switches). Readers of the
  canonical switches differ on case. Shell and script code compares exactly, so
  `"True"` doesn't activate one there. Workflow expressions such as
  `vars.NAME == 'true'` [ignore case](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#operators),
  so there it does. New switches never take `0` and `1`, `yes` and `no`, or
  presence alone.
- **Only the organization defines its safety brakes and cost gates.** They cannot
  declare repository overrides: no repository may define a variable named
  `AUTOMATION_LANES_ENABLED` or `METERED_API_KEYS_ENABLED`, because GitHub would
  use it in place of the organization's value. Repository enrollment
  (`AUTOMATION_LANES_REPO_ENABLED`) adds a per-repo gate below the
  organization brake.
- **A repository's own value wins for stage opt-outs, provider kill switches,
  and capability opt-ins that declare `overrideScopes`.**
  `overrideScopes` names the other scope that may also define the switch. Where
  both define it, GitHub uses the repository's value, so a switch set at the
  organization doesn't reach a repository that has its own. Repositories may set
  `*_PROVIDER_DISABLED` kill switches locally for a provider they don't need,
  or opt a single repository into or out of an organization-scoped capability
  opt-in such as `MERGE_QUEUE_SELECTIVE_CI_ENABLED`.
- **Booleans inside code stay affirmative** (`isEnabled`, `canSeek`): a
  property, parameter or field always holds a value, so it has no unset state
  for a negative name to protect.

## Canonical automation switches

The single source of truth for canonical switch names, scopes (`organization` vs
`repository`), and unset defaults is
[`components/configuration-switches/switches.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.json)
(validated against
[`switches.schema.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.schema.json);
the table below is generated and drift-checked by
`components/configuration-switches/switch-docs.mjs`).
Automation lanes keep vendor-neutral safety brakes and stage opt-outs separate
from per-provider kill switches. A person flips a kill switch; a circuit breaker
trips by itself after failures. While a provider's kill switch is on, a lane
that runs on that provider starts no agent. With `ANTHROPIC_PROVIDER_DISABLED`
on and `OPENAI_PROVIDER_DISABLED` off, the review lane asks Codex for the code
and security reviews that run on Anthropic and does not run a spec check that
runs on Anthropic; every other lane that runs on Anthropic stops, and starts
again with its next scheduled run or triggering event after the kill switch is
turned off (triage, explore, research and label-started simplify runs, and
unblock runs for a pull request on which no review run completes, no checks run
fails and no trusted reviewer leaves open feedback, need to be started again by a
person).

<!-- configuration-switches-table:start -->
<!-- Generated from components/configuration-switches/switches.json by components/configuration-switches/switch-docs.mjs. Run `node components/configuration-switches/switch-docs.mjs write` after editing switches.json. -->

| Switch | Scope | Kind | Unset default | Description |
| --- | --- | --- | --- | --- |
| `AUTOMATION_LANES_ENABLED` | Organization | Safety brake (fail-closed) | Off (`disabled`) | Organization-wide kill switch; unset or any value other than "true" halts all automation lanes. |
| `AUTOMATION_LANES_REPO_ENABLED` | Repository | Safety brake (fail-closed) | Off (`disabled`) | Repository-level enrollment gate; set "true" to enable automation runs in that repo; to stop them, set it to "false". |
| `DEPENDABOT_REVIEW_ENABLED` | Organization | Capability opt-in (fail-closed) | Off (`disabled`) | Opt-in to the automatic AI review of a Dependabot update that needs one; unset starts no such review, so the update waits. |
| `MERGE_QUEUE_SELECTIVE_CI_ENABLED` | Organization | Capability opt-in (fail-closed) | Off (`disabled`) | Opt-in to selective CI in the merge queue: a queue run leaves out the jobs that the change does not affect. Unset runs full CI there, so every test and static analysis passes on the exact commit that becomes main. |
| `METERED_API_KEYS_ENABLED` | Organization | Cost gate (fail-closed) | Off (`disabled`) | Organization fail-closed pay-per-token API key opt-in ($0 default spend); unset blocks metered API keys across all providers and keeps subscription/OAuth-only execution. |
| `WORKFLOWS_DISABLED` | Organization | Kill switch | On (`enabled`) | Master switch for GitHub Actions: jobs that start by themselves are skipped, also in shared workflows. A skipped required check counts as passed, so a pull request can merge without its checks; after switching it off again, run the required checks on main. A run that a person starts by hand still works, except for the ad hoc agent. PR Check Contract keeps running, so hold labels still block a merge. No AI review starts; the status Pull Request Review then says that the change was not reviewed and does not block the merge. Unset leaves every workflow on. |
| `PR_TESTS_DISABLED` | Organization | Stage opt-out | On (`enabled`) | Leaves out the tests, which are the checks that execute the code, in pull request runs. Static analysis still runs, the merge queue runs the tests before the merge, and a run that a person starts by hand runs them too. Meant for private repositories, where each run costs minutes. Unset runs the tests in pull requests. |
| `PR_REVIEW_DISABLED` | Repository | Stage opt-out | On (`enabled`) | Master switch for the AI reviews of pull requests, for the organization or one repository. While it is on, no AI review starts, and the status Pull Request Review says that nobody reviewed the change and does not block the merge. Findings and holds still block the commit they were given for; a new commit gets past them. Use it while the reviewers are down for longer, so that reviews do not keep failing. Unset leaves the reviews on. |
| `PR_REVIEW_STATUS_DISABLED` | Organization | Stage opt-out | On (`enabled`) | Leaves out the commit status Pull Request Review after a passing review and in the merge queue. The reviews still run. It also leaves out the status of a change that was not reviewed because the AI review is down. A review that does not pass and the label needs-human still write the status, so the switch can only block a merge: where a repository requires the status, a commit without it waits. Meant for private repositories that do not require it, where each run costs minutes. Unset always writes the status. |
| `SECURITY_REVIEW_DISABLED` | Repository | Stage opt-out | On (`enabled`) | Turns off only the AI security review; a security-sensitive change then waits for the approval of the owner. To turn off every AI review, use PR_REVIEW_DISABLED. Unset leaves the security review on. |
| `ANTHROPIC_PROVIDER_DISABLED` | Organization | Kill switch | On (`enabled`) | Kill switch disabling the Anthropic provider across automation runs; unset keeps Anthropic enabled. |
| `OPENAI_PROVIDER_DISABLED` | Organization | Kill switch | On (`enabled`) | Stops the request for a Codex review when a Claude review could not run. |
| `GOOGLE_PROVIDER_DISABLED` | Organization | Kill switch | On (`enabled`) | Kill switch disabling the Google provider across automation runs; unset keeps Google enabled. |

<!-- configuration-switches-table:end -->

The Dependabot and agent auto-merge workflows (`pr-automerge-*.yml`) aren't lanes
and read none of these switches.

## Why

The negative name puts the default in absence. [NO_COLOR](https://no-color.org/)
uses the same shape: the variable, "when present and not an empty string
(regardless of its value), prevents the addition of ANSI color". It reads
presence, so `NO_COLOR=false` still turns color off; that is the reason for the
value rule above.

Mixed value rules cause wrong settings: a tool that reads some switches by
presence and others as booleans lets `0` mean on for one and off for another.
Claude Code's
[environment variables page](https://code.claude.com/docs/en/env-vars) shows
the hazard; read it for the current behavior of each variable. One value rule
for every switch removes the guesswork.

Code booleans follow the .NET
[Framework Design Guidelines](https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/names-of-type-members):
"DO name Boolean properties with an affirmative phrase (`CanSeek` instead of
`CantSeek`)."
