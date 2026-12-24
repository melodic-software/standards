# Literal-ban policy

Declarative organization policy (`policy.json`) and zero-dependency scanner promoting 15 recurring prose-only operational rules into deterministic checks with root-cause-fixing messages ([enforceability tiers](../../standards/engineering/enforceability-tiers.md)).

## Usage

```sh
node components/literal-ban-policy/check-literal-bans.mjs --root .
```

The pre-commit hook adds `--base HEAD --files <staged files>`, which leaves out the findings that those files already have in the last commit. During a merge it also adds `--base MERGE_HEAD`.

[`model-version.json`](model-version.json) holds one more rule in a policy of its own, for model names with a version. `npm run lint:literal-ban-policy` runs both. The rule is not in `policy.json`, because `melodic-software/claude-code-plugins` runs that file from `main` over all lines and still has such names. [`policy-ratchets`](../policy-ratchets/README.md) applies the same rule to the names that a change adds, in every repository that runs it.

[`policy-ratchets`](../policy-ratchets/README.md) applies `policy.json` in every repository that runs it, and each finding blocks.

## Exceptions

For a rule of `policy.json`:

- In a workflow or action file, which may hold no comments: an entry in `checks.ratchets.bannedLiteralExceptions` of `automation.json`, described in the [`policy-ratchets` README](../policy-ratchets/README.md#rules). This command reads it too: from the commit of `--base`, or from the working tree without `--base`.
- In any other file: that entry, or `literal-ban: allow <rule-id> <category>: <why>` on the line or directly above it. The [`no-suppression-growth`](../policy-ratchets/README.md#rules) ratchet blocks a new one without a category and a reason.

`internal-version-qualifier` judges the file name, so only an entry can except it.

An entry that the `policy-ratchets` refuse, such as one without a category or a link, is an error here too; at the commit of `--base` it excepts nothing, and the other entries still count.

For `model-version`, only the comment counts, and not in a workflow or action file: there, move the name to a script that the workflow calls.

`org-var-vendor-leak` permits canonical per-provider circuit breakers (`*_PROVIDER_DISABLED`) and temporarily exempts `vars.CLAUDE_EVALS_DISABLED` as a baseline exception until `claude-code-plugins` and `github-iac` migrate that switch.

`switch-inverted-polarity` bans inverted comparisons against `'false'` on `*_DISABLED` (`== 'false'`, `!= 'false'`) and `*_ENABLED` (`== 'false'`) Actions variables in `.github/workflows/*.{yml,yaml}` so switches use affirmative fail-closed checks (`== 'true'` for `*_ENABLED`, `!= 'true'` for `*_DISABLED`), while carrying the same `vars.CLAUDE_EVALS_DISABLED` baseline exception until that switch migrates.

## Admission evidence

- **Live consumers:** every repository that runs the `policy-ratchets` check of `melodic-software/ci-workflows`; `melodic-software/claude-code-plugins`, whose required checks also run the command above; and `melodic-software/standards` (`check-policies` in `.github/workflows/pr-require-checks.yml`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates recurring LLM review findings on 15 deterministic org-policy bans by failing fast with the owning API or command fix. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Org-policy JSON catalog and zero-dependency Node ESM runner owned in `standards`; Claude Code plugins stay in `claude-code-plugins`.
- **Alternatives and overlap:** Covers org-specific operational literals (`actions/cache@v[1-5]`, `gh actions-lock` without `--no-narrow`, `gh label create`, `eval: run`, `_No response_`, numeric switch values) that generic linters (`actionlint`, `shellcheck`, `biome`) do not know.
- **Operational fit:** Read-only, with no network calls.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-literal-bans.test.mjs` fires all 15 rules and checks the allow comments. `components/policy-ratchets/org-literal-rules.test.mjs` applies the fix that each message names and asserts that the finding clears.

## Enforcement rollout

**Blocking** in every repository.
