# Threat model: PR convention policy

## Assets

- `policy.json`: canonical allowed title types, required body sections, and
  closing-keyword rules, and the patterns that find evidence in a wrong place.

## Trust boundaries

| Actor | Trust |
| --- | --- |
| Policy authors in `melodic-software/standards` | Trusted to define org PR conventions. |
| `pull_request_target` workflow on default branch | Trusted base-ref definition; head-branch PR content is untrusted input to validation only. |
| PR author title/body | Untrusted content validated against policy; never executed. |

## Guarantees

- A test validates `policy.json` against `policy.schema.json` before a change merges.
- A pull request body cannot stall the check through a pattern: `gh preflight` runs them with Go's
  [`regexp`](https://pkg.go.dev/regexp), which takes time linear in the size of the text.

## Residual risks

- A compromised policy merge could weaken conventions fleet-wide until
  reverted; mitigation is the same reviewed merge path as every other standards
  component.
- Title/body validation does not prove linked issues exist, only that the
  markers are present.
- The patterns find known forms of a wrong place in a body. They read no comment and no review, and
  they do not recognize evidence on a branch.

## Review triggers

Re-review when adding new policy axes, or executing a fetched source.
