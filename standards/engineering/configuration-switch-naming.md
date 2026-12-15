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
  (`PR_REVIEW_DISABLED`, `SECURITY_REVIEW_DISABLED`) and per-provider circuit
  breakers (`ANTHROPIC_PROVIDER_DISABLED`, `OPENAI_PROVIDER_DISABLED`,
  `GOOGLE_PROVIDER_DISABLED`) follow this rule. The one exception is
  `CLAUDE_EVALS_DISABLED` in `claude-code-plugins`: its eval workflows run only
  while it is `"false"`, so unset means evals are stopped.
- **A switch that turns on a default-off or fail-closed behavior is named `<THING>_ENABLED`.**
  Unset, empty, or any value other than `"true"` means off, so the name and
  fail-closed `$0`-spend defaults agree. The organization safety brake
  (`AUTOMATION_LANES_ENABLED`), metered API key cost gates
  (`METERED_API_KEYS_ENABLED` — fail-closed `$0` default spend across all paid
  provider API keys; never use `_DISABLED` for pay-per-token API credits), and
  local runner opt-ins (`LOCAL_CODEX_RUNNER_ENABLED`,
  `LOCAL_GEMINI_RUNNER_ENABLED`) follow this rule.
- **`AUTOMATION_LANES_REPO_ENABLED` always needs an explicit value.** Set it to
  `"true"` to enroll a repository. To stop one, set both it and the legacy
  `FACTORY_LANES_REPO_ENABLED` to `"false"`; deleting them isn't enough.
- **Set values as exact lowercase `"true"` or `"false"`.** Every canonical switch
  declares `activationValue: "true"`. Except for `AUTOMATION_LANES_REPO_ENABLED`
  above, any other value (`"1"`, `"yes"`, empty, or unset) leaves the switch in
  its `unsetState` (`disabled` for fail-closed `*_ENABLED` brakes, `enabled` for
  default-on `*_DISABLED` opt-outs and circuit breakers). Readers of the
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
- **A repository's own value wins for stage opt-outs and provider circuit breakers.**
  `overrideScopes` names the other scope that may also define the switch. Where
  both define it, GitHub uses the repository's value, so a switch set at the
  organization doesn't reach a repository that has its own. Repositories may set
  `*_PROVIDER_DISABLED` circuit breakers locally for a provider they don't need.
- **Booleans inside code stay affirmative** (`isEnabled`, `canSeek`): a
  property, parameter or field always holds a value, so it has no unset state
  for a negative name to protect.

## Canonical automation switches

The single source of truth for canonical switch names, scopes (`organization` vs
`repository`), and unset defaults (except `AUTOMATION_LANES_REPO_ENABLED`, above) is
[`components/configuration-switches/switches.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.json)
(validated against
[`switches.schema.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.schema.json)).
Automation lanes separate vendor-neutral safety brakes and stage opt-outs from
per-provider circuit breakers so disabling one provider degrades pipelines to
remaining providers without halting automation.

| Switch | Scope | Kind | Unset default |
| --- | --- | --- | --- |
| `AUTOMATION_LANES_ENABLED` | Organization | Safety brake (fail-closed) | Off (halted unless `"true"`) |
| `AUTOMATION_LANES_REPO_ENABLED` | Repository | Safety brake | None to rely on (`"true"` enrolls; to stop, set this and `FACTORY_LANES_REPO_ENABLED` to `"false"`) |
| `METERED_API_KEYS_ENABLED` | Organization | Cost gate (fail-closed) | Off (`$0` API spend unless `"true"`) |
| `LOCAL_CODEX_RUNNER_ENABLED` | Repository | Runner opt-in (fail-closed) | Off (no Codex self-hosted routing unless `"true"`) |
| `LOCAL_GEMINI_RUNNER_ENABLED` | Repository | Runner opt-in (fail-closed) | Off (no Gemini self-hosted routing unless `"true"`) |
| `PR_REVIEW_DISABLED` | Repository | Stage opt-out | On (code review enabled) |
| `SECURITY_REVIEW_DISABLED` | Repository | Stage opt-out | On (security review enabled) |
| `ANTHROPIC_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (Anthropic enabled) |
| `OPENAI_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (OpenAI enabled) |
| `GOOGLE_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (Google enabled) |

During transition rollouts, `switches.json` records same-polarity
`legacyAliases` (`FACTORY_LANES_ENABLED`, `FACTORY_LANES_REPO_ENABLED`,
`FACTORY_REVIEW_DISABLED`, `FACTORY_SECURITY_REVIEW_DISABLED`,
`CLAUDE_PROVIDER_DISABLED`, `CODEX_PROVIDER_DISABLED`,
`GEMINI_PROVIDER_DISABLED`) and explicit opposite-polarity
`invertedLegacyAliases` (`CLAUDE_API_KEYS_DISABLED` on
`METERED_API_KEYS_ENABLED`) until consumers finish cutting over.

The `ci-workflows` reusable workflows read only the canonical names, so a legacy
name set for them, such as `FACTORY_REVIEW_DISABLED` or
`FACTORY_SECURITY_REVIEW_DISABLED`, changes nothing. No workflow reads
`CLAUDE_API_KEYS_DISABLED` either: a workflow may use a metered Claude API key
only while `METERED_API_KEYS_ENABLED` is `"true"`.

A few caller workflows still read the legacy lane names beside the canonical
ones. There a non-empty canonical value wins, so the legacy value counts only
while the canonical name is unset. The `babysit-prs` merge script in
`claude-code-plugins` reads only the legacy lane names when it runs outside the
merge lane, so stopping every lane takes `"false"` in both
`AUTOMATION_LANES_ENABLED` and `FACTORY_LANES_ENABLED`, and no repository
variable named `AUTOMATION_LANES_ENABLED`
([GitHub's precedence](https://docs.github.com/en/actions/reference/workflows-and-actions/variables#configuration-variable-precedence)).
The Dependabot and agent auto-merge workflows (`pr-automerge-*.yml`) aren't lanes
and read none of these switches.

| Legacy switch | Scope | Read by | Unset default | Stops when |
| --- | --- | --- | --- | --- |
| `FACTORY_LANES_ENABLED` | Organization | Caller workflows and `babysit-prs` | Halted | any value other than `"true"` |
| `FACTORY_LANES_REPO_ENABLED` | Repository | Caller workflows | Allowed | `"false"` |
| `FACTORY_LANES_REPO_ENABLED` | Repository | `babysit-prs` | Halted | any value other than `"true"` |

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
