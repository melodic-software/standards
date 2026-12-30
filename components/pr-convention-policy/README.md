# PR convention policy

The rules for titles, body sections and issue links of pull requests, as data: [`policy.json`](policy.json) with its schema [`policy.schema.json`](policy.schema.json) and a [threat model](THREAT-MODEL.md). Two programs apply them:

- Before a pull request opens, [`gh preflight pr`](https://github.com/melodic-software/gh-preflight) reads `policy.json` through the [provider manifest](../preflight-providers/manifest.json).
- In CI, the `check-contract` composite of `ci-workflows` (`.github/actions/pr-require-checks/check-contract`), which the `pr-check-contract.yml` workflow of each repository runs through `check-pr-contract`.

## The standard

- **PR titles:** [Conventional Commits](https://www.conventionalcommits.org/) with allowed types, each with its meaning, in [`policy.json`](policy.json) (including non-release-impacting `security`).
- **PR bodies:** Linkage markers, negated-closer triggers, required/optional sections, and the briefing limit live in [`policy.json`](policy.json). No source gives a length for a body, so `briefingMaxLines` is our own judgment. In `check-contract`, only title and `do-not-merge` hard-fail by default; missing linkage/sections warn and comment unless `linkage-mode: enforce` is set.
- **What the gate reads:** `check-contract` reads the title types from [`commit-convention.yml`](../commit-convention/README.md) at run time. It has its own copy of the issue-link rules until melodic-software/ci-workflows#2483 replaces that copy with `gh-preflight`, so change both together until then. Body section names are the exception: the gate reads them from the pull request template, so they change when the generated template syncs. A missing section blocks a merge only under `linkage-mode: enforce`.
- **No always-loaded rule:** a synced `.claude/rules/` file once repeated the body contract. It was retired because it used context in every Claude Code session, reached no other tool, and pull requests in repositories that had it still missed the rules. A rules file cannot load only when a pull request is opened, because nothing in that layer fires on `gh pr create`. So a session without the `source-control` plugin that uses `gh pr create --body` sees no body rules first. This is accepted: a miss is advisory by default, and the gate comments right after the pull request opens.

### Generated copies

[`contract-docs.mjs`](contract-docs.mjs) generates two prose artifacts from `policy.json` + [`components/issue-body-contract/contract.json`](../issue-body-contract/contract.json):

1. [`PULL_REQUEST_TEMPLATE.md`](PULL_REQUEST_TEMPLATE.md) (synced via `pr-template` to `melodic-software/.github`, using `body.sectionGuidance` keyed identically to `requiredSections`).
2. [`standards/process/filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md) (read from `main` via [standards/README.md](../../standards/README.md#standards-index)).

After editing `policy.json` or `contract.json`, run `node components/pr-convention-policy/contract-docs.mjs write` and commit the rendered copies (`npm run lint:contract-docs` fails CI on drift).
