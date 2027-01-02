# Issue-body contract

[`contract.json`](contract.json) is the one record of what an org issue body holds. It defines each
section once: heading, when it is required, description, and `lines`, each with an `id` and a `label`.
A section whose instruction depends on the type has `descriptions` instead of `description`, with one
text for each type that uses it.
`missing` is the text of the state to write while the content of a section or line is missing; the
states stand in [`policy.json`](../pr-convention-policy/README.md#the-standard). Per issue type (bug,
feature, task), it lists the sections, the template and the native issue type. `templateComment` is
the comment at the top of every template, also of the pull request template.
`comments.actionRequired` is the pinned comment for what a person must do: its heading, its
description and the label of each kind of item. An instruction of a section names that comment as
`{actionRequired}`, and the generators put the heading there. Everything that writes or checks an
issue body reads the contract:

| Consumer | How it gets the contract |
| --- | --- |
| Org issue templates in `melodic-software/.github` `.github/ISSUE_TEMPLATE/` | [`issue-templates.mjs`](issue-templates.mjs) generates [`templates/`](templates/) from the contract; the sync (`issue-templates` component) materializes them byte-exact, and the [managed-files guard](../managed-files-guard/README.md) there fails a pull request that edits one by hand |
| Automated issue renderers and body checks | [`issue-body.mts`](issue-body.mts) loads `contract.json`, renders issue bodies in contract order with contract headings, parses fenced-code-safe sections, and validates bodies against the contract |
| `gh preflight issue` | Checks an issue body against the contract |
| The filing guide, read from `main` through the org [standards index](../../standards/README.md#standards-index) | [`contract-docs.mjs`](../pr-convention-policy/contract-docs.mjs) generates the types, the sections and the filing steps into [`filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md); `npm run lint:contract-docs` fails CI when it lags the contract |

`config.yml` (blank issues off, the `SUPPORT.md` contact link) stays owned by
`melodic-software/.github`; the sync never touches it.

## Changing a template

Edit `contract.json`. Then run `node components/issue-body-contract/issue-templates.mjs write` and
`node components/pr-convention-policy/contract-docs.mjs write`, and commit the results.
`npm run lint:issue-templates` fails CI when the committed templates differ from what the contract
generates; `npm run test:issue-templates` holds the generator and the contract rules. When a
template's file name changes, change the destination in `distribution/sync-manifest.yml` and run
`node distribution/dest-paths.mjs write`; the sync then deletes the old template in each target.

## Rules the contract keeps

- **Ids.** A program names a section by its key and a line by its `id`, never by the heading or the
  label. Both ids stay when the heading or the label changes, so a new text needs no change in a
  program.
- **Headings.** A template writes each section as `## <heading>`; a body check accepts either level
  in `headingLevels`. A `folded` section is a `<details>` block instead, and its `<summary>` holds
  the heading.
- **No order at filing.** A template applies no label: filing an issue does not
  [order its build](../../standards/process/issue-tracker.md#order-a-build).
- **No `_No response_`.** GitHub writes it for a skipped form field; no committed template or prompt
  carries it.

## Ownership

Owner: the standards maintainers. Rollback: revert the admitting pull request.
