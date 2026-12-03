# Configuration switch naming

A configuration switch is a value outside the code that turns a behavior on or
off: an environment variable, a CI, organization or repository variable, or a
settings key. Name it so that leaving it unset is always the normal, safe state.
[`naming.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md)
owns names in general; this file owns only on/off switches.

## Rules

- **A switch that turns off a default-on behavior is named `<THING>_DISABLED`.**
  Unset or empty means the default: on. No caller needs a `|| 'true'` fallback,
  and a missing variable never turns the behavior off by accident. Organization
  variables following this rule include `CLAUDE_REVIEW_DISABLED`,
  `CLAUDE_SECURITY_REVIEW_DISABLED`, and `CLAUDE_API_KEYS_DISABLED`.
- **A switch that turns on a default-off behavior is named `<THING>_ENABLED`.**
  Unset or empty means off.
- **Fail-closed safety brakes (carve-out for existing kill switches).** A safety
  brake that halts autonomous execution when its variable is unset, empty, or
  unreadable fails closed unless explicitly set to `"false"`. Existing
  fail-closed `*_DISABLED` brakes (`CLAUDE_LANES_DISABLED` and
  `CLAUDE_LANES_REPO_DISABLED` in `azure-iac`'s token broker and `ci-workflows`'s
  `check-kill-switch`) keep their names to avoid live organization-variable
  churn and document their fail-closed contract at the reader. Every **new**
  opt-in or fail-closed factory switch uses `<THING>_ENABLED` (for example,
  `FACTORY_<THING>_ENABLED`), where unset or any value other than `"true"` means
  off, so the name and fail-closed default agree without an exception.
- **Values are `true` and `false`.** Read the value as `true`, compared without
  case (or exact lowercase `"false"` for fail-closed brakes above); any other
  value, unset included, takes the safe default. New switches never take `0`
  and `1`, `yes` and `no`, or presence alone.
- **Booleans inside code stay affirmative** (`isEnabled`, `canSeek`): a
  property, parameter or field always holds a value, so it has no unset state
  for a negative name to protect.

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
