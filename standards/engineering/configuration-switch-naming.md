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
  breakers (`CLAUDE_PROVIDER_DISABLED`, `CODEX_PROVIDER_DISABLED`,
  `GEMINI_PROVIDER_DISABLED`) follow this rule.
- **A switch that turns on a default-off or fail-closed behavior is named `<THING>_ENABLED`.**
  Unset, empty, or any value other than `"true"` means off, so the name and
  fail-closed `$0`-spend defaults agree without an exception. Safety brakes
  (`AUTOMATION_LANES_ENABLED`, `AUTOMATION_LANES_REPO_ENABLED`), metered API key
  cost gates (`CLAUDE_API_KEYS_ENABLED` — fail-closed `$0` default spend; never
  use `_DISABLED` for pay-per-token API credits), and local runner opt-ins
  (`LOCAL_CODEX_RUNNER_ENABLED`, `LOCAL_GEMINI_RUNNER_ENABLED`) follow this rule.
- **Values are `true` and `false`.** Read the value as `true`, compared without
  case (or exact lowercase `"true"` for fail-closed `*_ENABLED` brakes); any
  other value, unset included, takes the safe default. New switches never take
  `0` and `1`, `yes` and `no`, or presence alone.
- **Booleans inside code stay affirmative** (`isEnabled`, `canSeek`): a
  property, parameter or field always holds a value, so it has no unset state
  for a negative name to protect.

## Canonical automation switches

The single source of truth for canonical switch names, scopes (`organization` vs
`repository`), and unset defaults is
[`components/configuration-switches/switches.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.json)
(validated against
[`switches.schema.json`](https://github.com/melodic-software/standards/blob/main/components/configuration-switches/switches.schema.json)).
Automation lanes separate vendor-neutral safety brakes and stage opt-outs from
per-provider circuit breakers so disabling one provider degrades pipelines to
remaining providers without halting automation.

| Switch | Scope | Kind | Unset default |
| --- | --- | --- | --- |
| `AUTOMATION_LANES_ENABLED` | Organization | Safety brake (fail-closed) | Off (halted unless `"true"`) |
| `AUTOMATION_LANES_REPO_ENABLED` | Repository | Safety brake (fail-closed) | Off (halted unless `"true"`) |
| `CLAUDE_API_KEYS_ENABLED` | Organization | Cost gate (fail-closed) | Off (`$0` API spend unless `"true"`) |
| `LOCAL_CODEX_RUNNER_ENABLED` | Repository | Runner opt-in (fail-closed) | Off (no Codex self-hosted routing unless `"true"`) |
| `LOCAL_GEMINI_RUNNER_ENABLED` | Repository | Runner opt-in (fail-closed) | Off (no Gemini self-hosted routing unless `"true"`) |
| `PR_REVIEW_DISABLED` | Repository | Stage opt-out | On (code review enabled) |
| `SECURITY_REVIEW_DISABLED` | Repository | Stage opt-out | On (security review enabled) |
| `CLAUDE_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (provider enabled) |
| `CODEX_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (provider enabled) |
| `GEMINI_PROVIDER_DISABLED` | Organization | Provider circuit breaker | On (provider enabled) |

During transition rollouts, `switches.json` records `legacyAliases`
(`FACTORY_LANES_ENABLED`, `FACTORY_LANES_REPO_ENABLED`,
`FACTORY_REVIEW_DISABLED`, `FACTORY_SECURITY_REVIEW_DISABLED`,
`CLAUDE_API_KEYS_DISABLED`) until consumers finish cutting over.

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
