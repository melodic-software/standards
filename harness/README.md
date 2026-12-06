# harness

Shared contract-test infrastructure for components and repository contracts.

- **Shell contract tests (`harness/shell/`):** Co-locate `*.test.sh` beside the script under test, source `harness/shell/lib.sh` (see file for assertion helpers), and end with `[[ $FAILED -eq 0 ]] || exit 1`. Run all or selected suites with `bash harness/shell/run-tests.sh [path/to/file.test.sh]`.
- **Repository contracts (`harness/contracts/`):** `npm run test:repo-contracts` and `npm run lint:repo-contracts` enforce maintenance-workflow issue boundaries, `standards/README.md` index/URL integrity, `docs/adr/` shape, Dependabot lockfile coverage, and component README structure/pin sync.
- **Factory glossary (`harness/glossary/`):** `npm run test:factory-glossary` and `npm run lint:factory-glossary` verify `standards/process/factory-glossary.md` structure and first-mention linking.
