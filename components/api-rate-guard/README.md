# API rate guard

Canonical GitHub API rate-limit classification, budget thresholds, and request-latch runtime distributed via the `api-rate-guard` component in `distribution/sync-manifest.yml`.

## Files

- `rate-guard.mjs`: Request-counting fetch wrapper, rate-limit latch, stop-file coordinator, and re-exports of the split helper modules.
- `rate-limits.mjs`: Pool definitions, built-in thresholds, `rate-limits.json` loader, and REST/GraphQL route normalization.
- `rate-limit-classify.mjs`: Response header/body rate-limit classification and reset-time extraction.
- `rate-limits.json`: Default pool thresholds and start/defer/sweep floors.
- `fixtures/rate-guard.vectors.json`: Cross-language conformance vectors for HTTP response rate-limit classification.
- `fixtures/rate-guard-cli.vectors.json`: Cross-language conformance vectors for stop files, stderr patterns, and route matching.

## Consumers

- `melodic-software/ci-workflows`: `.github/actions/setup-api-budget/`
- `melodic-software/claude-code-plugins`: `.github/actions/log-api-budget/` (via `dest-overrides`)

Validate changes locally with `npm run test:api-rate-guard`.
