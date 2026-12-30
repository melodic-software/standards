# Threat model: PR convention policy

## Assets

- `policy.json`: canonical allowed title types, required body sections, and
  closing-keyword rules.

## Trust boundaries

| Actor | Trust |
| --- | --- |
| Policy authors in `melodic-software/standards` | Trusted to define org PR conventions. |
| `pull_request_target` workflow on default branch | Trusted base-ref definition; head-branch PR content is untrusted input to validation only. |
| PR author title/body | Untrusted content validated against policy; never executed. |
| `ci-workflows` `run.sh`, run by `lockstep-analyzer.mjs` | Org-owned code executed on sample bodies only: the awk analyzer under `gawk --sandbox` with a minimal environment, no token, and a timeout (see README, Behavioral lockstep). |

## Guarantees

- A test validates `policy.json` against `policy.schema.json` before a change merges.

## Residual risks

- A compromised policy merge could weaken conventions fleet-wide until
  reverted; mitigation is the same reviewed merge path as every other standards
  component.
- Title/body validation does not prove linked issues exist, only that the
  markers are present.

## Review triggers

Re-review when adding new policy axes, or executing a fetched source from
outside the org or with a weaker sandbox.
