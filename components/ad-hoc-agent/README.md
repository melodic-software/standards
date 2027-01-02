# Ad hoc agent caller

Sync-managed thin caller workflow (`.github/workflows/on-ad-hoc-agent.yml`) rendered from `renderAdHocAgent` in [`distribution/render-workflow-callers.mjs`](../../distribution/render-workflow-callers.mjs) (verified in CI by `npm run lint:workflow-callers`) and distributed via `distribution/sync-manifest.yml` to opt-in repositories enrolled in parameterized ad hoc cloud agent execution.

## Ownership and delivery

| Manifest component | Source | Destination |
| --- | --- | --- |
| `ad-hoc-agent-caller` | `components/ad-hoc-agent/on-ad-hoc-agent.yml` | `.github/workflows/on-ad-hoc-agent.yml` |

## Contract

- Triggers strictly on `workflow_dispatch` with operator/console inputs (`task_title`, which starts the run name, `capability`, `mode` in `readonly`/`verify`/`draft-pr`/`pr`, `hold`, `task_instructions`, `issue_artifact_ref`, `closes_issue`, `exclude_paths`, `context_repos`, `context_repo_ids`, `prefetch_urls`, `base_branch`), gated on `AUTOMATION_LANES_ENABLED == 'true'`, `AUTOMATION_LANES_REPO_ENABLED == 'true'`, and `github.ref == format('refs/heads/{0}', github.event.repository.default_branch)` before any runner starts.
- Delegates directly to `melodic-software/ci-workflows/.github/workflows/ad-hoc-agent.yml@v1` (`actions.lock: []`) with least-privilege permissions (`actions: read`, `contents: read`, `id-token: write`, `issues: write`, `pull-requests: read`; every job of the called workflow states its own, and only the one that comments on the issue of a run without a pull request writes to issues), the `automations` role Claude secrets, and optional non-Claude provider secrets (`CODEX_AUTH_JSON`, `OPENAI_API_KEY`, `GEMINI_API_KEY`; fail-soft when unset and gated by `METERED_API_KEYS_ENABLED` for metered keys).
