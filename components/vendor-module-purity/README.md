# Vendor module purity

Canonical lexical purity verifier for zero-I/O vendored JavaScript bundles, distributed via the `vendor-module-purity` component in `distribution/sync-manifest.yml` from an independent trust root (`melodic-standards-sync`) so a vendored bundle never ships the scanner that audits it.

## Files

- `vendor-module-purity.mjs`: Deterministic defense-in-depth lexical purity check (`scanJsModule`, `assertPureVendorModule`; a static heuristic rather than a runtime sandbox) that enforces strict `./`/`../` in-bundle imports with URL/escape normalization and rejects `node:*` builtins, dynamic code primitives (`import()`, `require`, `eval`, `Function`, `.constructor` / `["constructor"]`), and host globals (`process`, `fetch`, `WebSocket`, `XMLHttpRequest`, `child_process`, `globalThis`, `global`, `self`). Annotated with `// @ts-check` and JSDoc for `tsc --checkJs`.
- `vendor-module-purity.test.mjs`: Contract unit tests covering comment/string/template/regex lexing, parent-escape rejection, dynamic-loader rejection, and host-global blocking.

## Consumers

- `melodic-software/ci-workflows`: `.github/scripts/standards-engines/vendor-module-purity/vendor-module-purity.mjs`
- `melodic-software/automation-console`: `.github/scripts/standards-engines/vendor-module-purity/vendor-module-purity.mjs`
- `melodic-software/azure-iac`: `src/lanes-token-broker/test/vendor-module-purity.mjs` (via `dest-overrides`)

Validate changes locally with `npm run test:vendor-module-purity`.
