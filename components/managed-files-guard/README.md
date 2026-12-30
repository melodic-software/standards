# managed-files-guard

Enforces that non-sync pull requests do not hand-edit sync-managed files listed in `distribution/sync-manifest.yml` ([ADR 0012](../../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md)).

## Inline execution in `run-checks.yml`

Standalone synced `.github/workflows/pr-check-managed-files*.yml` caller workflows are retired. Repositories invoke `melodic-software/ci-workflows/.github/actions/check-managed-files` inline inside their existing `pr-require-checks.yml` call to `melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1` by setting `"managed-files-guard": true` in `options-json`:

```yaml
uses: melodic-software/ci-workflows/.github/workflows/run-checks.yml@v1
with:
  options-json: '{"managed-files-guard":true}'
```

## Contract

- **Enforced via `CI Status`:** Inline guard failures fail `run-checks`, which fails `CI Status`. `melodic-standards-sync[bot]` PRs carrying the `standards-sync` label and `dependabot[bot]`-only PRs are exempted by the action.
- **Coverage:** A `melodic-software` repository that `distribution/sync-manifest.yml` does not list fails the check. This repository passes as the source. For other owners the check does nothing. The local preflight check also passes an unlisted repository.
- **Link to the shared policy:** Every sync target sets `"conventions": { "standardsRepository": "melodic-software/standards" }` in `automation.json` as its canonical config home. During migration, `check-managed-files` (`standards-link.sh`) also still checks legacy `standards_repository: melodic-software/standards` in `docs/conventions/source-control.yaml`, and in the `source-control.yaml` of its convention home when `AGENTS.md` or `CLAUDE.md` names another folder. That setting makes the shared comment policy and commit convention apply. A pull request that removes or changes it, or that points the convention home at a folder without it, fails. To leave the shared policy, first remove the repository from `targets` in the sync manifest.
- **Own hook file:** When a change touches `.lefthook/repository.yml` and `lefthook.yml` is managed, that file must not reach a shared job tagged `security` or `guardrails`, or the preflight job: no job entry with its name, no name or tag of it or of a group around it in `exclude_tags`, and no `skip`, `only`, `files` or all-covering `exclude` on its hook. `gh preflight` checks this at a push; the `check-managed-files` action does not. So a file that stops the pre-push hook itself is found only by a manual `gh preflight` or in the review. The rule does not follow `extends` or the settings of a group.
- **Fast path:** Unrelated PRs resolve managed paths via the zero-dependency [`distribution/dest-paths.json`](../../distribution/dest-paths.json) / [`distribution/dest-paths-index.mjs`](../../distribution/dest-paths-index.mjs) index.
- **Permissions:** Requires only `contents: read` and `pull-requests: read` on the `run-checks` caller job.
