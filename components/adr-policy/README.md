# ADR policy

[Architecture decision records](../../standards/engineering/architecture-decision-records.md) defines the standard. See the [defaults](policy.json), [override schema](policy.schema.json), [examples](fixtures/good/docs/adr/) and [preflight provider](../preflight-providers/README.md).

```sh
node components/adr-policy/check-adrs.mjs --repo .
node components/adr-policy/check-adrs.mjs --help
```

Apply overrides in `.github/adr-policy.json`, then `--config <path>`. Each baseline is a list of repository-relative file paths. See the [standards override](../../.github/adr-policy.json) for a single-file exception.

Use a full checkout for number history. A shallow or missing Git history produces a note. Warnings exit 0, blocking findings exit 1, and invalid input or execution failures exit 2.
