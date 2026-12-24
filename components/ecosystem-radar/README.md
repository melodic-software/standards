# Ecosystem radar

Zero-dependency Node ESM scanner for quarterly tooling and runtime health monitoring across the organization.

## Signals

1. **Runtime EOL & New LTS (`endoflife.date`):** Alerts when a pinned runtime cycle (Node.js, Python, .NET, Go, PowerShell, Ubuntu runners) is EOL or within `thresholds.eolWarningMonths` (default `6` months), or when a newer active LTS cycle ships for `checkNewLts: true` runtimes.
2. **Repository Health & Major Jumps (GitHub API):** Alerts when a pinned tool repository is archived, has `pushed_at` older than `thresholds.staleRepoMonths` (default `18` months), or releases a strictly higher major version.
3. **Supply-Chain Posture (OpenSSF Scorecard):** Alerts when third-party non-platform tools marked `scorecardCheck: true` drop below `thresholds.minScorecardScore` (default `6.5`).

## Usage

Validate the registry offline (used in PR checks):

```sh
node components/ecosystem-radar/check-ecosystem-radar.mjs --validate-only
```

Run a live quarterly scan and write JSON + Markdown reports (`hasFindings` gates issue creation so CI opens a tracking issue only when signals fire):

```sh
node components/ecosystem-radar/check-ecosystem-radar.mjs \
  --output-json radar.json \
  --output-markdown radar.md
```

## Ownership

- **Owner:** `melodic-software/standards` (`tools.json`, `tools.schema.json`, `check-ecosystem-radar.mjs`).
- **Scheduled execution:** Quarterly workflow in `melodic-software/ci-workflows`.
- **Verification:** `check-ecosystem-radar.test.mjs` covers schema validation and all three signal families using hermetic mocked HTTP responses.
- **Rollback:** Remove `components/ecosystem-radar/` and its `package.json` / workflow entries.
