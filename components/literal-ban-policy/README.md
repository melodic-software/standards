# Literal-ban policy

Declarative organization policy (`policy.json`) and zero-dependency scanner promoting 12 recurring prose-only operational rules into deterministic checks with root-cause-fixing messages ([enforceability tiers](../../standards/engineering/enforceability-tiers.md)).

## Enforced rules (`policy.json`)

| Rule ID | Target | Standard |
| --- | --- | --- |
| `switch-numeric-boolean` | Workflows & scripts | [`configuration-switch-naming.md`](../../standards/engineering/configuration-switch-naming.md) |
| `workflow-shell-sleep` | Workflows | [`engineering-philosophy.md`](../../standards/engineering/engineering-philosophy.md) |
| `issue-form-agent-ready` | Issue forms | [`issue-tracker.md`](../../standards/process/issue-tracker.md) |
| `issue-empty-sentinel` | Issue forms & prompts | [`issue-body-contract`](../issue-body-contract/README.md) |
| `actions-lock-narrow` | Workflows & scripts | [`github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md) |
| `actions-cache-downgrade` | Workflows & actions | [`github-actions-workflows.md`](../../standards/engineering/github-actions-workflows.md) |
| `issue-title-bracket-prefix` | Workflows & scripts | [`issue-tracker.md`](../../standards/process/issue-tracker.md#issue-titles) |
| `adhoc-gh-label-create` | Workflows & scripts | [`issue-tracker.md`](../../standards/process/issue-tracker.md) |
| `single-value-eval-run-label` | Workflows | [`issue-tracker.md`](../../standards/process/issue-tracker.md) |
| `raw-git-push-force` | Workflows & scripts | [`agent-safety.md`](../../standards/process/agent-safety.md) |
| `floating-runner-latest` | Workflows | [`runner-policy`](../runner-policy/README.md) |
| `internal-version-qualifier` | Workflow & script paths | [`code-quality.md`](../../standards/review/code-quality.md#authoring-hygiene) |

## Usage

```sh
node components/literal-ban-policy/check-literal-bans.mjs --root .
```

Place `literal-ban: allow <rule-id> <reason>` on or directly above a line to justify a narrow, rule-scoped exception.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (enforced blocking in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:literal-ban-policy` and `npm run lint:literal-ban-policy`) and `melodic-software/ci-workflows` (`factory-checks.yml` Wave 2.3 gate).
- **Owner and outcome:** Owned by `melodic-software/standards`. Eliminates recurring LLM review findings on 12 deterministic org-policy bans by failing fast with the owning API or command fix. Rollback removes the directory and the `package.json` / CI entries.
- **Delivery boundary:** Org-policy JSON catalog and zero-dependency Node ESM runner owned in `standards`; reusable CI execution wraps it from `ci-workflows`; agnostic audit tooling stays in `claude-code-plugins`.
- **Alternatives and overlap:** Covers org-specific operational literals (`actions/cache@v[1-5]`, `gh actions-lock` without `--no-narrow`, `gh label create`, `eval: run`, `_No response_`, numeric switch values) that generic linters (`actionlint`, `shellcheck`, `biome`) do not know.
- **Operational fit:** Exercised against `melodic-software/standards` (9 matching files, under 50 ms, read-only, zero network calls): 0 findings and 0 false positives.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-literal-bans.test.mjs` validates all 12 rules in `policy.json`, exercises a negative fixture firing all 12 rules, and verifies rule-scoped inline allow comments.

## Enforcement rollout

Begins **blocking** on `melodic-software/standards` immediately because live observation proved 0 findings and 0 false positives across the full repository.
