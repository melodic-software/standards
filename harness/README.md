# harness

Shared contract-test infrastructure for components and repository contracts.

- **Shell contract tests (`harness/shell/`):** Co-locate `*.test.sh` beside the script under test, source `harness/shell/lib.sh` (see file for assertion helpers), and end with `[[ $FAILED -eq 0 ]] || exit 1`. Run all or selected suites with `bash harness/shell/run-tests.sh [path/to/file.test.sh]`. Suites run at the same time, 4 by default (`RUN_TESTS_JOBS` changes that), so a suite must write only to its own temporary directory; results print in argument order. With `CI=true`, any `SKIP:` line fails the run.
- **Git settings of tests:** `harness/shell/with-test-git-settings.sh` hides the user's and the machine's Git settings. `run-tests.sh` and `lib.sh` use it; start any other test command through it. The `test:*` npm scripts load the same settings from `harness/use-test-git-settings.mjs`. In CI the user's settings cannot sign (`write-unusable-git-settings.sh`), so a test that reaches them fails.
- **Repository contracts (`harness/contracts/`):** `npm run test:repo-contracts` and `npm run lint:repo-contracts` enforce maintenance-workflow issue boundaries, `standards/README.md` index/URL integrity, `docs/adr/` shape, Dependabot lockfile coverage, and component README structure/pin sync.
