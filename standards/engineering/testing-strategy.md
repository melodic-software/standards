# Testing strategy

Authoring standard for where correctness constraints live, how tests are layered, when to apply property-based testing, and how tautological tests are blocked automatically. Diff-time review bars (coverage gaps, test quality, and verification honesty) live in [testing review criteria](https://github.com/melodic-software/standards/blob/main/standards/review/testing.md); hook and CI execution placement lives in [check placement](https://github.com/melodic-software/standards/blob/main/standards/engineering/check-placement.md).

## Constraint layering

Push every constraint into the earliest layer that can enforce it, combining the [Testing Trophy](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications) with Lauren Tan's Inverse Trust Pyramid:

| Layer | Mechanism | Role |
|---|---|---|
| **1. Mistake-proof design** | Types, module boundaries, APIs that make invalid states unrepresentable | Eliminate whole defect classes structurally before code can compile or wire |
| **2. Static analysis and automated tests** | Linters, AST rules, unit tests, and integration tests | Catch mechanical violations and behavioral regressions deterministically before merge |
| **3. Runtime verification** | End-to-end checks, runtime assertions, and smoke verification | Verify assembled critical flows across real external boundaries |
| **4. Prose and review** | Written standards and human or agent review | Reserved for irreducible judgment that no earlier layer can decide ([enforceability tiers](https://github.com/melodic-software/standards/blob/main/standards/engineering/enforceability-tiers.md)) |

When a recurring defect escapes into review or production, promote the safeguard as far toward Layer 1 as its nature allows rather than adding another prose reminder.

## Test-level placement

Invest effort where confidence per unit of maintenance cost is highest:

- **Static analysis:** enforce syntax, types, and mechanical invariants without executing code.
- **Unit tests:** cover pure logic, domain rules, state transitions, and algorithmic edge cases with fast, isolated feedback.
- **Integration tests:** carry the bulk of behavioral confidence by exercising real module, storage, serialization, and protocol boundaries rather than mocking internal collaborators.
- **End-to-end tests:** protect a small set of critical user or operator flows through the assembled system.
- **No coverage percentage target:** treat line and branch coverage as a diagnostic aid, never as a definition of done or a default gate ([test effectiveness](https://github.com/melodic-software/standards/blob/main/guidance/correctness/test-effectiveness.md)).
- **No tautological tests or empty test bodies:** every test must fail when the behavior it protects regresses. Always-green self-comparisons and empty test callbacks are defects, not coverage.

## Which tests run when

| Event | Tests | Why |
|---|---|---|
| Pull request | Only those that the change can break ([test impact analysis](https://learn.microsoft.com/en-us/azure/devops/pipelines/test/test-impact-analysis)) | Fast feedback |
| Merge queue | All, as part of full CI on the exact commit that becomes the new `main` | A test that the selection missed fails here and not on `main` |
| Schedule, weekly by default | All | Finds faults that no change caused, such as a new runner image |
| Any other event, or a selection that fails | All | An unknown case never runs fewer tests by accident |

Pull requests use selective CI: a run contains only the jobs or tests that the change needs. The merge queue uses full CI: no job is left out because of what the change touched, static analysis included. [Mergify](https://docs.mergify.com/merge-queue/batches/selective-ci) and [Apache Airflow](https://github.com/apache/airflow/blob/main/dev/breeze/doc/ci/04_selective_checks.md) use these terms the same way. For tests alone, the term is test impact analysis.

- **Unknown files select everything.** A changed file that no selection rule covers starts all tests. Give such files a rule, so that this stays rare.
- **Declare links between languages.** When a test in one language checks a file in another, the selection rule names that file.
- **A selective pass is not a full pass.** The merge queue does not reuse a pull request run while it runs full CI.
- **Every part is a setting.** The table is the default. On/off parts are [configuration switches](https://github.com/melodic-software/standards/blob/main/standards/engineering/configuration-switch-naming.md) with an organization value that a repository can override (`MERGE_QUEUE_SELECTIVE_CI_ENABLED` for the merge queue), the selection rules live in each repository, and the time of the scheduled run is the `cron` line of its `pr-require-checks.yml`.

A full queue run keeps out every fault that the tests can find. A fault from outside, or a test that passes only sometimes, can still turn `main` red later; the scheduled run finds it.

## Property-based testing

Apply property-based testing (PBT) proportionally to input space and defect blast radius:

| Tier | Scope | Examples and invariants |
|---|---|---|
| **Strong-PBT** | Parsers, serializers, codecs, security and trust boundaries, state machines, mathematical logic | Round-trip (`decode(encode(x)) == x`), idempotency, algebraic laws, model equivalence, unauthorized-transition absence |
| **Narrow-PBT** | Sanitizers, allowlists, path and URL guards, input normalizers | Adversarial character classes, path traversal, encoding edge cases, allowlist soundness |
| **Skip-PBT** | Thin I/O glue, pure wiring, configuration plumbing, trivial wrappers | Cover with focused example-based unit or integration tests instead |

### Deterministic seed policy

1. **Fixed seed in blocking runs:** every property-based test in a blocking git hook or pull-request check MUST pass an explicit, fixed PRNG seed so results are reproducible across machines and retries.
2. **Actionable counterexample on failure:** a failing run MUST report the seed and shrunk counterexample needed to replay the exact failure locally.
3. **Lock regressions as examples:** once a shrunk counterexample reveals a bug, add it as a permanent example-based regression test alongside the property.
4. **Exploratory fuzzing stays non-blocking:** randomized or time-seeded sweeps belong in scheduled or local exploratory runs, never in blocking pull-request gates.

## Deterministic Layer-2 enforcement

Unmistakable test theater is blocked deterministically at Layer 2 rather than left to code review:

- **`ast-grep` anti-tautology rules** (`gate: new-only`): `ast-grep` blocks self-comparing assertions and empty JavaScript/TypeScript test bodies; see [anti-tautology and empty tests](https://github.com/melodic-software/standards/blob/main/components/ast-grep/README.md#anti-tautology-and-empty-tests) for the authoritative rule set, matched forms, and exclusions.
- **`policy-ratchets` `cant-fail-test`** ([policy ratchets](https://github.com/melodic-software/standards/blob/main/components/policy-ratchets/README.md#rules)): complements the AST rules with test-file hygiene checks for conditional assertions, early returns, mock-only oracles, focused tests, and retry masking.

## Sources

- Kent C. Dodds, ["The Testing Trophy and Testing Classifications"](https://kentcdodds.com/blog/the-testing-trophy-and-testing-classifications)
- Lauren Tan, *"All Code Is Slop (Except Mine)"* (AI Engineer; Inverse Trust Pyramid)
- Koen Claessen and John Hughes, *"QuickCheck: A Lightweight Tool for Random Testing of Haskell Programs"* (ICFP 2000)
