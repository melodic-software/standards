# Configuration switch naming

A configuration switch is a value outside the code that turns a behavior on or
off: an environment variable, a CI, organization or repository variable, or a
settings key. Name it so that leaving it unset is always the normal, safe state.
[`naming.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md)
owns names in general; this file owns only on/off switches.

## Rules

- **A switch that turns off a default-on behavior is named `<THING>_DISABLED`.**
  Unset or empty means the default: on. No caller needs a `|| 'true'` fallback,
  and a missing variable never turns the behavior off by accident. Vendor-neutral
  stage opt-outs (`FACTORY_REVIEW_DISABLED`, `FACTORY_SECURITY_REVIEW_DISABLED`),
  per-provider circuit breakers (`CLAUDE_PROVIDER_DISABLED`,
  `CODEX_PROVIDER_DISABLED`, `GEMINI_PROVIDER_DISABLED`), and credential-leg
  opt-outs (`CLAUDE_API_KEYS_DISABLED`) follow this rule.
- **A switch that turns on a default-off or fail-closed behavior is named `<THING>_ENABLED`.**
  Unset, empty, or any value other than `"true"` means off, so the name and
  fail-closed default agree without an exception. Canonical factory safety
  brakes (`FACTORY_LANES_ENABLED`, `FACTORY_LANES_REPO_ENABLED`) follow this
  rule.
- **Values are `true` and `false`.** Read the value as `true`, compared without
  case (or exact lowercase `"true"` for fail-closed `*_ENABLED` brakes, and exact
  lowercase `"false"` for legacy fail-closed `*_DISABLED` aliases during
  cutover); any other value, unset included, takes the safe default. New
  switches never take `0` and `1`, `yes` and `no`, or presence alone.
- **Booleans inside code stay affirmative** (`isEnabled`, `canSeek`): a
  property, parameter or field always holds a value, so it has no unset state
  for a negative name to protect.

## Canonical factory switches

Factory automation separates vendor-neutral lane and stage controls from
per-provider circuit breakers so disabling one provider degrades pipelines to
remaining providers instead of halting the factory. During cutover, readers in
`azure-iac`'s token broker and `ci-workflows` dual-read legacy `CLAUDE_*`
aliases alongside the canonical names; retire each alias once live organization
and repository variables finish cutting over.

| Switch | Kind | Unset default | Dual-read cutover alias |
| --- | --- | --- | --- |
| `FACTORY_LANES_ENABLED` | Org safety brake (fail-closed) | Off (halted unless `"true"`) | `CLAUDE_LANES_DISABLED` (fail-closed; permits execution only when `"false"`) |
| `FACTORY_LANES_REPO_ENABLED` | Repo safety brake (fail-closed) | Off (halted unless `"true"`) | `CLAUDE_LANES_REPO_DISABLED` (fail-closed; permits execution only when `"false"`) |
| `CLAUDE_PROVIDER_DISABLED` | Provider circuit breaker | On (provider enabled) | None |
| `CODEX_PROVIDER_DISABLED` | Provider circuit breaker | On (provider enabled) | None |
| `GEMINI_PROVIDER_DISABLED` | Provider circuit breaker | On (provider enabled) | None |
| `FACTORY_REVIEW_DISABLED` | Stage opt-out | On (review stage enabled) | `CLAUDE_REVIEW_DISABLED` |
| `FACTORY_SECURITY_REVIEW_DISABLED` | Stage opt-out | On (security review enabled) | `CLAUDE_SECURITY_REVIEW_DISABLED` |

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
