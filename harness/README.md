# harness

Shared contract-test infrastructure for components and repository contracts.

- **Shell contract tests (`harness/shell/`):** Co-locate `*.test.sh` beside the script under test, source `harness/shell/lib.sh` (see file for assertion helpers), and end with `[[ $FAILED -eq 0 ]] || exit 1`. Run all or selected suites with `bash harness/shell/run-tests.sh [path/to/file.test.sh]`. With `CI=true`, any `SKIP:` line fails the run.
- **Repository contracts (`harness/contracts/`):** `npm run test:repo-contracts` and `npm run lint:repo-contracts` enforce maintenance-workflow issue boundaries, `standards/README.md` index/URL integrity, `docs/adr/` shape, Dependabot lockfile coverage, component README structure/pin sync, and that a workflow runs every test file.
- **Automation glossary (`harness/glossary/`):** `npm run test:automation-glossary` and `npm run lint:automation-glossary` verify `standards/process/automation-glossary.md` structure and first-mention linking.
