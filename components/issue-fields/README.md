# Issue fields

Single-source manifest ([`fields.json`](fields.json)), JSON Schema ([`fields.schema.json`](fields.schema.json)), and validator ([`fields.mjs`](fields.mjs)) declaring the canonical organization Issue Types, single-select Issue Fields, option sets, and valid `Work status` transitions (`issueTypes` must match the `nativeType` of every type in [`components/issue-body-contract/contract.json`](../issue-body-contract/contract.json)).

Private organization numeric field and option IDs are intentionally excluded from this public repository; `melodic-software/github-iac` maps these canonical names to live organization IDs in `.github/governance-verify/expected-org-security.json`.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:issue-fields`, `npm run lint:issue-fields`, `npm run lint:repo-contracts`, and `components/pr-convention-policy/contract-docs.mjs`), `standards/process/issue-tracker.md`, `standards/process/filing-prs-and-issues.md`, and cross-repo issue triage/admission automation reading canonical field and option names.
- **Owner and outcome:** Owned by `melodic-software/standards`. Gives triage, admission, and documentation one machine-validated SSOT for organization issue types and field option names while keeping private numeric GitHub IDs isolated in `github-iac`. Rollback removes `components/issue-fields/` and reverts the script and doc references.
- **Delivery boundary:** Manifest, JSON Schema, and zero-dependency validator live in `standards`. `melodic-software/github-iac` owns the private live-org numeric ID mapping in `.github/governance-verify/expected-org-security.json`.
- **Alternatives and overlap:** [`issue-tracker.md`](../../standards/process/issue-tracker.md) documents operational process and funnel rules; [`components/issue-body-contract/`](../issue-body-contract/README.md) owns the sections and templates of an issue body; this component owns the canonical organization Issue Type and Issue Field option catalog.
- **Operational fit:** Zero-dependency Node ESM script (<20 ms, read-only, offline).
- **Upstream health & legal/security fit:** First-party repository data and Node standard library only; strictly free of private organization IDs.
- **Update path:** Maintained in-repo alongside organization issue-field changes in `melodic-software/github-iac`.
- **Verification:** `fields.test.mjs` verifies Ajv Draft 2020-12 schema compliance (referencing `schemas/v1/domain-enums.schema.json`), completeness of all 3 Issue Types and 5 Issue Fields (23 options), public-repo numeric-ID rejection, `Size: large` split flag, transition invariants, cross-contract `nativeType` alignment, and CLI argument handling.
