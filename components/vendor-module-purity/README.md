# Vendor module purity

Deterministic defense-in-depth lexical purity verifier ([`vendor-module-purity.mjs`](vendor-module-purity.mjs)) for zero-I/O vendored JavaScript bundles—a static heuristic rather than a runtime sandbox. It lives here, apart from the bundles, so a bundle never ships the scanner that audits it.

## Consumers

- `melodic-software/ci-workflows`: reads it from a downloaded checkout of this repository
- `melodic-software/automation-console` and `melodic-software/azure-iac`: fetch it at a recorded commit with [`shared-files`](../shared-files/README.md)
