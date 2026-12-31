# harness

Shared contract-test infrastructure for components and repository contracts.

- **Shell contract tests (`harness/shell/`):** Co-locate `*.test.sh` beside the script under test, source `harness/shell/lib.sh`, and end with `[[ $FAILED -eq 0 ]] || exit 1`. `bash harness/shell/run-tests.sh` runs suites in parallel (default `4`, override via `RUN_TESTS_JOBS`), so each suite must write only to its own temp dir; `CI=true` fails on any `SKIP:` line.
- **Skipped tests:** Outside CI a missing tool or checkout skips a test with the reason; in CI the skip fails the run. Skip with `skip_case` or `skip_suite` in shell, `t.skip(reason)` in Node and `skipUnless` or `skipTest` in Python. Start Node tests with `node --test --config-file=harness/node-test.config.json` and Python tests with `python3 harness/run-unittest.py`; the repository contracts reject a command that does not.
- **Node test settings:** [`node-test.config.json`](node-test.config.json) sets the reporter, the Git settings and the number of parallel test files for every Node test command. An option on the command line overrides it.
- **Hermetic Git settings:** `harness/shell/with-test-git-settings.sh`, and `harness/use-test-git-settings.mjs` for Node tests, hide host Git settings. Start other test commands through the script; CI configures unusable signing settings (`write-unusable-git-settings.sh`) so leaked host config fails.
- **Repository contracts:** [`harness/contracts/check-repo-contracts.mjs`](contracts/check-repo-contracts.mjs) enforces repository-level invariants (run via `package.json` scripts).
