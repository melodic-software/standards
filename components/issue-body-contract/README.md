# Issue-body contract

[`contract.json`](contract.json) is the one record of what an org issue body holds. It defines each
section once (heading, when it is required, description) and lists, per issue type (bug, feature,
task), the sections, the template and the native issue type. Everything that writes or checks an
issue body reads it:

| Consumer | How it gets the contract |
| --- | --- |
| Org issue templates in `melodic-software/.github` `.github/ISSUE_TEMPLATE/` | [`issue-templates.mjs`](issue-templates.mjs) generates [`templates/`](templates/) from the contract; the sync (`issue-templates` component) materializes them byte-exact, and the [managed-files guard](../managed-files-guard/README.md) there fails a pull request that edits one by hand |
| The issues the daily audits of this repository open | [`issue-body.ts`](../../.github/capabilities/shared/issue-body.ts) reads the headings and their order from the contract; [`issue-body.test.ts`](../../.github/capabilities/shared/issue-body.test.ts) checks each text against it |
| `gh preflight issue` | Checks an issue body against the contract |
| The filing guide, read from `main` through the org [standards index](../../standards/README.md#standards-index) | [`contract-docs.mjs`](../pr-convention-policy/contract-docs.mjs) generates the types, the sections and the filing steps into [`filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md); `npm run lint:contract-docs` fails CI when it lags the contract |

`config.yml` (blank issues off, the `SUPPORT.md` contact link) stays owned by
`melodic-software/.github`; the sync never touches it.

## Changing a template

Edit `contract.json`, run `node components/issue-body-contract/issue-templates.mjs write` and
`node components/pr-convention-policy/contract-docs.mjs write`, and commit the results.
`npm run lint:issue-templates` fails CI when the committed templates differ from what the contract
generates; `npm run test:issue-templates` holds the generator and the contract rules. When a
template's file name changes, change the destination in `distribution/sync-manifest.yml` and run
`node distribution/dest-paths.mjs write`; the sync then deletes the old template in each target.

## Rules the contract keeps

- **Headings.** A template writes each section as `## <heading>`; a body check accepts either level
  in `headingLevels`.
- **No status at filing.** A template applies no label and no `Work status`: an unset value is the
  triage floor, and `agent-ready` is set at triage.
- **No `_No response_`.** GitHub writes it for a skipped form field; no committed template or prompt
  carries it.

## Ownership

Owner: the standards maintainers. Rollback: revert the admitting pull request.
