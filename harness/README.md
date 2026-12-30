# harness

Shared contract-test infrastructure for components and repository contracts.

- **Shell contract tests (`harness/shell/`):** Co-locate `*.test.sh` beside the script under test, source `harness/shell/lib.sh`, and end with `[[ $FAILED -eq 0 ]] || exit 1`. `bash harness/shell/run-tests.sh` runs suites in parallel (default `4`, override via `RUN_TESTS_JOBS`), so each suite must write only to its own temp dir; `CI=true` fails on any `SKIP:` line.
- **Hermetic Git settings:** `harness/shell/with-test-git-settings.sh` (and `harness/use-test-git-settings.mjs` for Node `test:*` scripts) hides host Git settings. Start non-harness test commands through it; CI configures unusable signing settings (`write-unusable-git-settings.sh`) so leaked host config fails.
- **Repository contracts:** [`harness/contracts/check-repo-contracts.mjs`](contracts/check-repo-contracts.mjs) enforces repository-level invariants (run via `package.json` scripts).
