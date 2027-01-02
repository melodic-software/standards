# PR convention policy

The rules for titles, body sections and issue links of pull requests, as data: [`policy.json`](policy.json) with its schema [`policy.schema.json`](policy.schema.json) and a [threat model](THREAT-MODEL.md). [`gh preflight pr`](https://github.com/melodic-software/gh-preflight) applies the rules for the body in both places:

- Before a pull request opens, it reads `policy.json` through the [provider manifest](../preflight-providers/manifest.json).
- In CI, the `check-contract` composite of `ci-workflows` (`.github/actions/pr-require-checks/check-contract`), which the `pr-check-contract.yml` workflow of each repository runs through `check-pr-contract`, runs it with the same `policy.json`.

## The standard

- **PR titles:** [Conventional Commits](https://www.conventionalcommits.org/) with allowed types, each with its meaning, in [`policy.json`](policy.json) (including non-release-impacting `security`).
- **PR bodies:** Closing keywords, negated-closer triggers, the required and optional sections with the lines of each (`sectionLines`), and the briefing limit live in [`policy.json`](policy.json). No source gives a length for a body, so `briefingMaxLines` is our own judgment. A finding in the title, the body or the blocking labels fails `check-contract`. A repository that sets `linkage-mode: advisory` gets only a comment for the body.
- **Ids:** `body.sectionIds` gives each section an id, and each labeled line in `sectionLines` has an `id`. Programs find a section, line or state by its id, which stays when the heading, label or text changes.
- **States and refused words:** `states` and `refusedWords` in [`policy.json`](policy.json) hold, for pull requests and for issues, the words for missing, open or checked content with their meanings, and the words that nobody writes instead. [`states.mts`](states.mts) reads the states for the programs of this repository.
- **Evidence:** `evidence` in [`policy.json`](policy.json) is the one record of where images, videos, reports and long logs belong, for pull requests and for issues. [`evidence.mjs`](evidence.mjs) checks it, and the generator puts it into the [filing guide](../../standards/process/filing-prs-and-issues.md#evidence). `gh preflight` reads it at run time, for its scaffold and to refuse a body that matches a pattern of a wrong place.
- **What the gate reads:** `check-contract` reads the title types from [`commit-convention.yml`](../commit-convention/README.md) at run time. Section names, required/optional status, labeled lines, and issue-link rules all come directly from `policy.json` (via `gh preflight pr` with `prContractPolicy` configured; `gh-preflight` ignores repository PR templates for validation so the synced PR template remains authoring chrome generated from the same record, unless a repository sets `prContract.requiredSections` in `.preflight.json` or `checks.prContract.requiredSections` in `automation.json`, which replaces the list).
- **No always-loaded rule:** a synced `.claude/rules/` file once repeated the body contract. It was retired because it used context in every Claude Code session, reached no other tool, and pull requests in repositories that had it still missed the rules. A rules file cannot load only when a pull request is opened, because nothing in that layer fires on `gh pr create`. So a session without the `source-control` plugin that uses `gh pr create --body` sees no body rules first. This is accepted: the gate fails and comments right after the pull request opens.

### Generated copies

[`contract-docs.mjs`](contract-docs.mjs) generates two prose artifacts from `policy.json` + [`components/issue-body-contract/contract.json`](../issue-body-contract/contract.json), which holds the comment at the top of every template:

1. [`PULL_REQUEST_TEMPLATE.md`](PULL_REQUEST_TEMPLATE.md) (synced via `pr-template` to `melodic-software/.github`, using `body.sectionLines`, whose keys equal `requiredSections` and then `optionalSections`).
2. [`standards/process/filing-prs-and-issues.md`](../../standards/process/filing-prs-and-issues.md) (read from `main` via [standards/README.md](../../standards/README.md#standards-index)).

After editing `policy.json` or `contract.json`, run `node components/pr-convention-policy/contract-docs.mjs write` and commit the rendered copies (`npm run lint:contract-docs` fails CI on drift). A change of `contract.json` also changes the [issue templates](../issue-body-contract/README.md#changing-a-template).
