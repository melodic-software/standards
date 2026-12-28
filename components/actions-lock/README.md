# Actions lock verifier

Offline verifier ([`verify-actions-lock.mjs`](verify-actions-lock.mjs)) checking that
`.github/workflows/actions.lock` matches the step-level external action references in
onboarded GitHub Actions workflows and self-repository composite actions (`$/...`).

## Validation

```sh
node --test components/actions-lock/verify-actions-lock.test.mjs
node components/actions-lock/verify-actions-lock.mjs --root .
```

## Contract invariants

- Verifies lockfile schema version (`v0.0.3`), `workflows`, and `dependencies` mappings.
- Detects missing action refs, stale workflow refs, missing dependency entries, malformed
  `sha1-<40-hex>` commits, mismatched SHA pins, and orphaned dependency entries.
- Follows `$/...` self-repository composite actions (including `parallel:` step blocks) while
  rejecting path escapes outside the repository root.
- The `verify-actions-lock` action of `melodic-software/ci-workflows` runs it from a checkout of this repository; local preflight runs `gh actions-lock --verify --no-onboard` via [`melodic-software/gh-preflight`](https://github.com/melodic-software/gh-preflight).
