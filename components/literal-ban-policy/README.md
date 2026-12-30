# Literal-ban policy

Declarative organization policy (`policy.json`) and zero-dependency scanner promoting recurring prose-only operational rules into deterministic checks with root-cause-fixing messages ([enforceability tiers](../../standards/engineering/enforceability-tiers.md)).

## Usage

```sh
node components/literal-ban-policy/check-literal-bans.mjs --root .
```

The pre-commit hook of a repository that does not run [`policy-ratchets`](../policy-ratchets/README.md) adds `--base HEAD --files <staged files>`, which leaves out the findings that those files already have in the last commit. During a merge it also adds `--base MERGE_HEAD`.

[`model-version.json`](model-version.json) holds one more rule in a policy of its own, for model names with a version. `npm run lint:literal-ban-policy` runs both. [`policy-ratchets`](../policy-ratchets/README.md) applies the same rule to the names that a change adds, in every repository that runs it.

[`known-account-id.json`](known-account-id.json) bans copies of the account IDs in [`trusted-actors.json`](../trusted-actors/trusted-actors.json), which its analyzer reads. Only `policy-ratchets` applies it, to the IDs that a change adds. It does not read JSON files, tests or fixtures.

[`policy-ratchets`](../policy-ratchets/README.md) applies `policy.json` in every repository that runs it. By default each finding blocks, in the commit hook also an old one in a staged file; its `mode` and `bannedLiterals` settings can make the findings advisory.

## How a rule reads a file

A rule reads the files that its `pathGlobs` name and its `excludeGlobs` do not. Globs are case-sensitive. A rule has a `pattern` or an `analyzer`.

- **`pattern`** is a regular expression for one line, or for the lines that a `\` at the end joins. A line that is only a comment is left out.
- **`analyzer`** names a [statement analyzer](lib/statement-analyzers.mjs) that reads the same lines.

Rules for shell commands, such as a forced push, are [ast-grep rules](../ast-grep/README.md#banned-commands), because a command needs a parser.

## Adding a rule

[`policy.schema.json`](policy.schema.json) describes the fields. The scanner also refuses what a schema cannot express: a second rule with the same `id`, and a `pattern` with `flags` that JavaScript cannot compile, such as an open bracket, a repeated flag, or `u` together with `v`.

`melodic-software/claude-code-plugins` runs `policy.json` from `main` over all lines, and an exception for a rule that `main` does not have yet is an error. So first correct what the new rule finds there, then merge the rule. Never name a file of one repository in `excludeGlobs`: it would be exempt in every repository.

## Exceptions

For a rule of `policy.json`:

- In a workflow or action file, which may hold no comments: an entry in `checks.ratchets.bannedLiteralExceptions` of `automation.json`, described in the [`policy-ratchets` README](../policy-ratchets/README.md#rules). This command reads it too: from the commit of `--base`, or from the working tree without `--base`.
- In any other file: that entry, or `literal-ban: allow <rule-id> <category>: <why>` on the line or directly above it. The [`no-suppression-growth`](../policy-ratchets/README.md#rules) ratchet blocks a new one without a category and a reason.

`internal-version-qualifier` judges the file name, so only an entry can except it.

An entry that the `policy-ratchets` refuse, such as one without a category or a link, is an error here too; at the commit of `--base` it excepts nothing, and the other entries still count.

For `model-version` and `known-account-id`, only the comment counts, and not in a workflow or action file: there, move the name or the ID to a script that the workflow calls.

`org-var-vendor-leak` permits canonical per-provider kill switches (`*_PROVIDER_DISABLED`) and temporarily exempts `vars.CLAUDE_EVALS_DISABLED` as a baseline exception until `ci-workflows` migrates that switch.

`switch-inverted-polarity` bans inverted comparisons against `'false'` on `*_DISABLED` (`== 'false'`, `!= 'false'`) and `*_ENABLED` (`== 'false'`) Actions variables in `.github/workflows/*.{yml,yaml}` so switches use affirmative fail-closed checks (`== 'true'` for `*_ENABLED`, `!= 'true'` for `*_DISABLED`), while carrying the same `vars.CLAUDE_EVALS_DISABLED` baseline exception until that switch migrates.

## Artifact branches

`legacy-artifact-branch-ref`: attach sanitized logs, reports and verification bundles to the issue as native [Issue Artifacts](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/using-artifacts-with-issues), never on a Git branch that exists only to hold them.

## Machine-specific paths

Machine-specific paths have no rule here, because the [home folder rule](../lefthook/guardrails/README.md#the-home-folder-rule) finds them.

## Admission evidence

- **Live consumers:** every repository that runs the `policy-ratchets` check of `melodic-software/ci-workflows`; and `melodic-software/standards` (`check-policies` in `.github/workflows/pr-require-checks.yml`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates recurring LLM review findings on deterministic org-policy bans by failing fast with the owning API or command fix. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Org-policy JSON catalog and zero-dependency Node ESM runner owned in `standards`.
- **Alternatives and overlap:** Covers org-specific operational literals (`actions/cache@v[1-5]`, `gh actions-lock` without `--no-narrow`, `eval: run`, `_No response_`, numeric switch values) that generic linters (`actionlint`, `shellcheck`, `biome`) do not know.
- **Operational fit:** Read-only, with no network calls.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-literal-bans.test.mjs` fires every rule and checks the allow comments. `components/policy-ratchets/org-literal-rules.test.mjs` applies the fix that each message names and asserts that the finding clears.
