# Issue fields

Single-source manifest ([`fields.json`](fields.json)), JSON Schema ([`fields.schema.json`](fields.schema.json)), and validator ([`fields.mjs`](fields.mjs)) declaring the canonical organization Issue Types, single-select Issue Fields, option sets, and valid `Work status` transitions.

Private organization numeric field and option IDs are intentionally excluded from this public repository; `melodic-software/github-iac` maps these canonical names to live organization IDs in `.github/governance-verify/expected-org-security.json`.

## Issue Types

| Issue Type | Meaning |
| --- | --- |
| `Task` | A chore, maintenance item, audit, or operational work item. |
| `Bug` | An unexpected defect or broken behavior. |
| `Feature` | A new capability or user-facing enhancement. |

## Organization Issue Fields

| Field | Data type | Options | Notes |
| --- | --- | --- | --- |
| `Work status` | `single_select` | `needs-triage`, `confirmed`, `needs-reporter-info`, `needs-owner-decision`, `needs-spec`, `needs-prototype`, `ready`, `agent-ready`, `needs-human`, `deferred` | Unset is the triage floor; `transitions` defines valid moves including the two-stage funnel (`triage -> ready`, `admission -> agent-ready`) and direct owner fast-path to `agent-ready`. |
| `Size` | `single_select` | `small`, `medium`, `large` | `large` carries `requiresSplit: true` and must be decomposed into smaller native sub-issues before admission. |
| `Priority` | `single_select` | `critical`, `high`, `medium`, `low` | Ranked 1 (highest) to 4 (lowest); leave unset rather than setting a placeholder. |
| `Complexity` | `single_select` | `low`, `medium`, `high` | Ranked 1 to 3. |
| `Uncertainty` | `single_select` | `known`, `knowable`, `unknown` | Ranked 1 to 3. |

## Contract invariants

- Every option name is lowercase kebab-case (`schemas/v1/domain-enums.schema.json#/$defs/kebabCase`).
- No field, option, or issue type entry may carry a private numeric organization ID.
- `Work status` declares `unsetMeaning: "triage-floor"` and a complete, self-loop-free `transitions` table covering `unset` and all 10 options, preserving Stage 1 triage (`needs-triage -> ready`), Stage 2 admission (`ready -> agent-ready`), and direct owner fast-path (`unset` / `needs-triage -> agent-ready`).
- `Size` option `large` declares `requiresSplit: true`.
- Declared `issueTypes` match every non-null `nativeType` in [`components/issue-body-contract/contract.json`](../issue-body-contract/contract.json).

## Validation

```sh
node --test components/issue-fields/fields.test.mjs
node components/issue-fields/fields.mjs --root .
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:issue-fields`, `npm run lint:issue-fields`, `npm run lint:repo-contracts`, and `components/pr-convention-policy/contract-docs.mjs`), `standards/process/issue-tracker.md`, `standards/process/filing-prs-and-issues.md`, and cross-repo issue triage/admission automation reading canonical field and option names.
- **Owner and outcome:** Owned by `melodic-software/standards`. Gives triage, admission, and documentation one machine-validated SSOT for organization issue types and field option names while keeping private numeric GitHub IDs isolated in `github-iac`. Rollback removes `components/issue-fields/` and reverts the script and doc references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`. `melodic-software/github-iac` owns the private live-org numeric ID mapping in `.github/governance-verify/expected-org-security.json`.
- **Alternatives and overlap:** [`issue-tracker.md`](../../standards/process/issue-tracker.md) documents operational process and funnel rules; [`components/issue-body-contract/`](../issue-body-contract/README.md) owns issue body headings and forms; this component owns the canonical organization Issue Type and Issue Field option catalog.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only; strictly free of private organization IDs.
- **Update path:** Maintained in-repo alongside organization issue-field changes in `melodic-software/github-iac`.
- **Verification:** `fields.test.mjs` verifies Ajv Draft 2020-12 schema compliance (referencing `schemas/v1/domain-enums.schema.json`), completeness of all 3 Issue Types and 5 Issue Fields (23 options), public-repo numeric-ID rejection, `Size: large` split flag, transition invariants, cross-contract `nativeType` alignment, and CLI argument handling.
