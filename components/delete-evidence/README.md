# Delete evidence callers

Sync-managed callers of `melodic-software/ci-workflows/.github/workflows/maintenance-delete-evidence.yml`. Every day, the called workflow deletes the evidence (the videos and images that agents attach to a pull request) of each pull request that was merged or closed at least `evidence.retentionDaysAfterClose` days ago. The default is 7; a repository changes it in its `automation.json`. Deleted evidence cannot be restored.

- Every public target with an agent that can publish evidence gets a caller: each one that manages `ad-hoc-agent-caller`, `pr-unblock-caller` or `work-implement-caller`. `ci-workflows` and `standards` have their own callers. A private repository gets none by default, because each daily run there uses at least one Actions minute of the plan. Without a caller, evidence stays until its expiry date. [Add a caller](../../distribution/README.md#delete-evidence-callers) says how a repository gets one.
- `node distribution/render-workflow-callers.mjs write` generates the files from `renderDeleteEvidence`. CI checks them with `npm run lint:workflow-callers`.
- The start minute differs per repository, and the manifest has no per-target values, so each target has its own file under `targets/` and its own component. `DELETE_EVIDENCE_START_MINUTES` lists the minutes, `OWN_DELETE_EVIDENCE_START_MINUTE` is that of `standards`, and `ci-workflows` uses 52.
- A run started by hand is a dry run unless `dry-run` is switched off.
- The called workflow runs only where the variables `AUTOMATION_LANES_ENABLED` and `AUTOMATION_LANES_REPO_ENABLED` are `true`. A scheduled run also stops while `WORKFLOWS_DISABLED` is `true`. To stop only the deletion in one repository, disable the workflow there: `gh workflow disable maintenance-delete-evidence.yml`.
