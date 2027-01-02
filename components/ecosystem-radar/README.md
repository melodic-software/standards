# Ecosystem radar

Zero-dependency Node ESM scanner for quarterly tooling and runtime health monitoring across the organization.

## Signals

The thresholds are set in [`tools.json`](tools.json).

`tools.json` holds no tool versions. The `version` of each tool names the repository (`repo`), the `file` and the `regex` of the line that pins it, and each scan reads that file from the `main` branch, without the GitHub token. Exactly one line has to match. Otherwise the report lists an error for the tool, skips its major version check and shows `unknown` as the pinned version in its other findings.

1. **Runtime EOL & New LTS (`endoflife.date`):** Alerts when a pinned runtime cycle (Node.js, Python, .NET, Go, PowerShell, Ubuntu runners) is EOL or within `thresholds.eolWarningMonths`, or when a newer active LTS cycle ships for `checkNewLts: true` runtimes.
2. **Repository Health & Major Jumps (GitHub API):** Alerts when a pinned tool repository is archived, has `pushed_at` older than `thresholds.staleRepoMonths`, or releases a strictly higher major version.
3. **Supply-Chain Posture (OpenSSF Scorecard):** Alerts when third-party non-platform tools marked `scorecardCheck: true` drop below `thresholds.minScorecardScore`.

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
- **Verification:** `check-ecosystem-radar.test.mjs` covers schema validation, the version pattern of each tool and all three signal families using hermetic mocked HTTP responses.
- **Rollback:** Remove `components/ecosystem-radar/` and its `package.json` / workflow entries.
