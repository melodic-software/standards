# Security scan caller

Weekly scan of private repositories for secrets in the Git history (gitleaks) and unsafe code (Opengrep). Public repositories do not get it, because they have GitHub's free secret scanning and [`codeql-scan`](../codeql-scan/README.md).

- `node distribution/render-workflow-callers.mjs write` generates `maintenance-scan-secrets-and-code-fleet.yml`. CI checks it with `npm run lint:workflow-callers`.
- Every private target in `distribution/sync-manifest.yml` manages `security-scan-caller`. A runner-policy test fails when a private target is missing.
- The scan only reports: findings are in the job summary of the weekly run. The run fails when a scan did not finish or read nothing.
- The [`ci-workflows` decision record](https://github.com/melodic-software/ci-workflows/blob/main/docs/adr/0005-scan-private-code-weekly-with-opengrep-and-semgrep-rules.md) has the reasons and the rule license limits.
