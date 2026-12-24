# Literal-ban policy

Declarative organization policy (`policy.json`) and zero-dependency scanner promoting 15 recurring prose-only operational rules into deterministic checks with root-cause-fixing messages ([enforceability tiers](../../standards/engineering/enforceability-tiers.md)).

## Usage

```sh
node components/literal-ban-policy/check-literal-bans.mjs --root .
```

The pre-commit hook adds `--base HEAD --files <staged files>`, which leaves out the findings that those files already have in the last commit. During a merge it also adds `--base MERGE_HEAD`.

[`model-version.json`](model-version.json) holds one more rule in a policy of its own, for model names with a version. `npm run lint:literal-ban-policy` runs both. The rule is not in `policy.json`, because `melodic-software/claude-code-plugins` runs that file from `main` over all lines and still has such names. [`policy-ratchets`](../policy-ratchets/README.md) applies the same rule to the names that a change adds, in every repository that runs it.

Place `literal-ban: allow <rule-id> <reason>` on or directly above a line to justify a narrow, rule-scoped exception.

`org-var-vendor-leak` permits canonical per-provider circuit breakers (`*_PROVIDER_DISABLED`) and temporarily exempts `vars.CLAUDE_EVALS_DISABLED` as a baseline exception until `claude-code-plugins` and `github-iac` migrate that switch.

`switch-inverted-polarity` bans inverted comparisons against `'false'` on `*_DISABLED` (`== 'false'`, `!= 'false'`) and `*_ENABLED` (`== 'false'`) Actions variables in `.github/workflows/*.{yml,yaml}` so switches use affirmative fail-closed checks (`== 'true'` for `*_ENABLED`, `!= 'true'` for `*_DISABLED`), while carrying the same `vars.CLAUDE_EVALS_DISABLED` baseline exception until that switch migrates.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (enforced blocking in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:literal-ban-policy` and `npm run lint:literal-ban-policy`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates recurring LLM review findings on 15 deterministic org-policy bans by failing fast with the owning API or command fix. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Org-policy JSON catalog and zero-dependency Node ESM runner owned in `standards`; Claude Code plugins stay in `claude-code-plugins`.
- **Alternatives and overlap:** Covers org-specific operational literals (`actions/cache@v[1-5]`, `gh actions-lock` without `--no-narrow`, `gh label create`, `eval: run`, `_No response_`, numeric switch values) that generic linters (`actionlint`, `shellcheck`, `biome`) do not know.
- **Operational fit:** Exercised against `melodic-software/standards` (read-only, zero network calls): 0 findings and 0 false positives.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-literal-bans.test.mjs` validates all 15 rules in `policy.json`, exercises a negative fixture firing all 15 rules, and verifies rule-scoped inline allow comments.

## Enforcement rollout

Begins **blocking** on `melodic-software/standards` immediately, on the operational-fit evidence above.
