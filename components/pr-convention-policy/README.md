# PR convention policy

Standards-internal machine-readable policy and validator for Conventional Commits PR titles, required body sections, and issue linkage ([`policy.json`](policy.json), [`policy.schema.json`](policy.schema.json), [`THREAT-MODEL.md`](THREAT-MODEL.md)). Not synced downstream: five repositories once carried copies that nothing ran. Repositories enforce the rules through `ci-workflows`' `check-contract` composite (`.github/actions/pr-require-checks/check-contract`), which their `pr-check-contract.yml` workflow runs through `check-pr-contract`.

```sh
node components/pr-convention-policy/pr-convention-policy.mjs \
  --title "feat(distribution): add pr-convention-policy component" \
  --body "$(cat components/pr-convention-policy/fixtures/good/pr-body.md)"
```

## The standard

- **PR titles:** [Conventional Commits](https://www.conventionalcommits.org/) with allowed types in [`policy.json`](policy.json) (including non-release-impacting `security`).
- **PR bodies:** Linkage markers, negated-closer triggers, required/optional sections, and briefing limits live in [`policy.json`](policy.json). In `check-contract`, only title and `do-not-merge` hard-fail by default; missing linkage/sections warn, comment, and apply `needs-issue-linkage` unless `linkage-mode: enforce` is set.
- **What the gate reads:** `check-contract` reads the title types from [`commit-convention.yml`](../commit-convention/README.md) at run time. It has the issue-link wording written into it, so a policy edit alone cannot change which issue links pass in another repository. Body section names are the exception: the gate reads them from the pull request template, so they change when the generated template syncs. A missing section blocks a merge only under `linkage-mode: enforce`.
- **No always-loaded rule:** a synced `.claude/rules/` file once repeated the body contract. It was retired because it used context in every Claude Code session, reached no other tool, and pull requests in repositories that had it still missed the rules. A rules file cannot load only when a pull request is opened, because nothing in that layer fires on `gh pr create`. So a session without the `source-control` plugin that uses `gh pr create --body` sees no body rules first. This is accepted: a miss is advisory by default, and the gate comments right after the pull request opens.
- **Lockstep checks:**
  - `npm run lint:pr-convention-copies` (on PRs): verifies live lockstep between `policy.json`, `ci-workflows`' `check-contract`, the `claude-code-plugins` `source-control` hook validator, and `melodic-software/.github`'s PR template.
  - `npm run audit:pr-convention-pins` (on `main` / weekly via `maintenance-audit-pr-convention-pins.yml`): audits the pins of the repositories listed in [`lockstep-constants.mjs`](lockstep-constants.mjs) (fails closed without a token).

### Generated copies

[`contract-docs.mjs`](contract-docs.mjs) generates two prose artifacts from `policy.json` + [`components/issue-body-contract/contract.json`](../issue-body-contract/contract.json):

1. [`PULL_REQUEST_TEMPLATE.md`](PULL_REQUEST_TEMPLATE.md) (synced via `pr-template` to `melodic-software/.github`, using `body.sectionGuidance` keyed identically to `requiredSections`).
2. [`standards/process/filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md) (read from `main` via [standards/README.md](../../standards/README.md#standards-index)).

After editing `policy.json` or `contract.json`, run `node components/pr-convention-policy/contract-docs.mjs write` and commit the rendered copies (`npm run lint:contract-docs` fails CI on drift).

### Behavioral lockstep

[`lockstep-behavior.mjs`](lockstep-behavior.mjs) runs a policy-generated matrix of positive, negative, negated-closer, and Markdown-masked bodies against both the `check-contract` `analyze_body` awk program (confined under `gawk --sandbox`) and the `source-control` `linkage::problems` bash library (`bash --noprofile --norc`, minimal env, 30s timeout, no GitHub token passed to either). Hermetic tests run against verbatim fixtures in [`fixtures/lockstep/`](fixtures/lockstep/).

Known edge divergences excluded from the shared matrix until aligned:

- `<!--` inside fenced/inline code and text following `-->` on a 4-space-indented line (composite masks comments and code in one pass; hook strips comments first).
- Unicode spaces (hook normalizes them to ASCII spaces; composite matches space/tab only).
- Inflected closing stems in the reference `pr-convention-policy.mjs` (both live copies accept GitHub's 9 standard forms).

#### Rollout

Behavioral copy comparisons block pull requests (`npm run lint:pr-convention-copies`). Consumer pin comparisons run on `main`, weekly, and on dispatch in `maintenance-audit-pr-convention-pins.yml`, because reading the private callers needs an App token that pull request runs cannot get. Both enforce deterministic policy parity with no report-only path.
