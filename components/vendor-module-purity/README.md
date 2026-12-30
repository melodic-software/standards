# Vendor module purity

Deterministic defense-in-depth lexical purity verifier ([`vendor-module-purity.mjs`](vendor-module-purity.mjs)) for zero-I/O vendored JavaScript bundles—a static heuristic rather than a runtime sandbox—distributed via the `vendor-module-purity` component in `distribution/sync-manifest.yml` from an independent trust root (`melodic-standards-sync`) so a vendored bundle never ships the scanner that audits it.

## Consumers

- `melodic-software/ci-workflows`: `.github/scripts/standards-engines/vendor-module-purity/vendor-module-purity.mjs`
- `melodic-software/automation-console` and `melodic-software/azure-iac`: fetch it at a recorded commit with [`shared-files`](../shared-files/README.md)
