# ADR policy

[Architecture decision records](../../standards/engineering/architecture-decision-records.md) defines the standard and [the template](template.md) the admission test and the format. See the [defaults](policy.json), [override schema](policy.schema.json), [examples](fixtures/good/docs/adr/) and [preflight provider](../preflight-providers/README.md).

```sh
node components/adr-policy/check-adrs.mjs --repo .
node components/adr-policy/check-adrs.mjs --help
```

Apply overrides in `.github/adr-policy.json`, then `--config <path>`. Each baseline is a list of repository-relative file paths.

Use a full checkout for number history. A shallow or missing Git history produces a note. Warnings exit 0, blocking findings exit 1, and invalid input or execution failures exit 2.
