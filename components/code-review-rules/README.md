# Code Review Rules section

Codex reviews pull requests on every Melodic Software repository and takes its
review guidance from a `## Code Review Rules` section in the root `AGENTS.md`
([Codex GitHub docs](https://learn.chatgpt.com/docs/third-party/github),
fetched 2026-09-30). Every non-archived repository except a `sandbox`-topic
test bed carries that section in the shape below, so the Codex reviewer gets
the same rules the Claude review lanes read.

## Shape

The section has two parts, in this order:

1. **The inherited block**, copied verbatim: the heading, one intro line, and
   one org-wide pointer to `REVIEW.md`.
2. **The per-repository slot**: zero or more pointer lines for rules the
   repository owns. A repository with none carries the inherited block alone.

Every line is a pointer. It opens with a short rule name, then links the file
that states the rule in full; it never copies the rule's text. List only
consequential, repository-specific rules that CI does not already enforce
mechanically. Codex follows a link to an in-repository file outside the diff:
a probe on the pilot repository (`melodic-software/claude-code-plugins`)
raised a finding citing the linked file
(`melodic-software/standards#656`, one run per arm).

## The inherited block

Review lanes read `melodic-software/standards`' `REVIEW.md` from `main` as the
org base and a repository's own root `REVIEW.md`, when it has one, as its
additions. Copy this block, with the one pointer line that matches whether the
repository has a root `REVIEW.md`:

```markdown
## Code Review Rules

Each line names a rule CI does not enforce; the linked file states it in full.

- Org-wide criteria: [`REVIEW.md`](https://github.com/melodic-software/standards/blob/main/REVIEW.md) in `melodic-software/standards`.
```

That pointer line is the case with no root `REVIEW.md`. Any other case
replaces it:

- the repository keeps its own root `REVIEW.md`:

  ```markdown
  - Org-wide criteria: [`REVIEW.md`](REVIEW.md), this repository's additions to the `melodic-software/standards` base.
  ```

- `standards` itself, the canonical source:

  ```markdown
  - Org-wide criteria: [`REVIEW.md`](REVIEW.md), the org base review lanes read from `main`.
  ```

The probe covered in-repository links only, so whether the Codex reviewer
fetches the canonical URL is unverified.

`standards` owns no other org-wide review rule that belongs in the block:
`REVIEW.md` already points into [`standards/review/`](../../standards/review/README.md),
and the pull-request title, body and `do-not-merge` contract is checked by the
`ci-status` pull-request contract step, so it stays out.

## Per-repository slot

Add lines after the inherited pointer, each in this form:

```markdown
- <Short rule name>: [rule](<path to the file that owns it>).
```

Point at whichever file already states the rule: a `.claude/rules/` file, a
`CLAUDE.md` or `AGENTS.md` section, a Cursor rule, an ADR, or a convention
document. Keep the section short; when a rule needs more than one line, the
linked file holds the rest.

## Check

[`code-review-rules.sh`](code-review-rules.sh) checks the section: the heading
appears once, its section holds the intro line verbatim, and it holds exactly
one `- Org-wide criteria:` line, a `REVIEW.md` pointer that links `REVIEW.md`
when the repository has a root `REVIEW.md` and the canonical URL when it does
not. A second `Org-wide criteria` line, at any indentation, fails the check even
when one of the two is correct, so a stale pointer cannot sit beside the right
one; the one pointer itself is unindented, as the inherited block is copied
verbatim.

- `code-review-rules.sh file` checks one checkout. The `check-repo-hygiene`
  job in `pr-require-checks.yml` runs it on this repository on every pull
  request, beside the contract test
  [`code-review-rules.test.sh`](code-review-rules.test.sh). The scheduled
  [`maintenance-audit-fleet`](../../.github/workflows/maintenance-audit-fleet.yml)
  workflow also runs `code-review-rules.sh file` against every non-archived,
  non-`sandbox` repository's shared sparse checkout in the daily fleet sweep,
  covering both public repositories and private repositories in the
  standards-sync App installation without extra Contents API calls.
- `code-review-rules.sh fleet` checks repositories directly through the GitHub
  contents API for on-demand or standalone runs. A private repository outside
  the installation is not visible to either token.
- Both listings skip a repository with the `sandbox` topic, such as
  `pr-pipeline-sandbox`: a disposable test bed carries no `REVIEW.md` pointer,
  even where `distribution/sync-manifest.yml` syncs it other payloads. `code-review-rules.sh names` holds that one filter for standalone API listings, and `maintenance-audit-fleet.yml` marks `sandbox` repositories during repository collection so the matrix skips their code-review-rules step.

Drift fails the fleet run with one error annotation per nonconforming
repository, and opens no issue. It blocks from admission without a report-only period: the run gates
no pull request, and the observation run on 2026-10-03 (all 17 non-archived
repositories) found exactly the expected baseline, the pilot passing and every
other repository missing the section, so the run fails until each
nonconforming repository lands its section.

## Ownership

- **Owner**: the `standards` maintainers.
- **Delivery boundary**: a check, not a synchronized file. Each repository's
  `AGENTS.md` is repository-owned content with a per-repository slot, and the
  distribution model has no partial-merge layer
  ([distribution contract](../../distribution/README.md)), so the section is
  copied once by a rollout pull request and held in place by the check.
- **Rollback**: delete the workflow and the code-review-rules steps in
  `check-repo-hygiene`; the sections already landed stay valid `AGENTS.md`
  content.
