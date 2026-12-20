# Work Implement Caller

Canonical thin caller workflow (`.github/workflows/on-work-implement.yml`) distributed via
`distribution/sync-manifest.yml` (`work-implement-caller`) to public repositories enrolled in
autonomous issue implementation.

## Contract

- Calls `melodic-software/ci-workflows/.github/workflows/verify-trigger.yml@main` (`runner: ubuntu-slim`)
  before `melodic-software/ci-workflows/.github/workflows/implement-work-item.yml@main`
  (`agent-runner: ubuntu-24.04`, `control-runner: ubuntu-slim`).
- Uses `toJSON(...)` escaping for broker and trace context fields inside `options-json`.
- Passes OAuth and BYO provider secrets only (zero metered `CLAUDE_API_KEY` pass-through) and
  keeps `cache-mode: none` with least-privilege permissions (`contents: read`, `id-token: write`).
- Public repositories only: private repositories stay unenrolled under the `$0` GitHub-hosted
  billing policy and fail closed in `components/runner-policy/`.
- Repositories with custom triggers or secret sets (such as `melodic-software/claude-code-plugins`)
  declare `work-implement-caller` under `locally-owned` in `distribution/sync-manifest.yml`.
