# Hadolint

Dockerfile linting policy for [Hadolint](https://github.com/hadolint/hadolint).
The exported payload is the root-canonical [`.hadolint.yaml`](../../.hadolint.yaml),
which `ci-workflows` reads from this repository at run time (it is not synced).

## Policy choices

- `failure-threshold: warning`: warnings and errors both fail CI.
- `DL3006` stays enforced: every base image in `FROM` must pin an explicit tag
  or digest (kept current automatically by Dependabot).
- `DL3008`, `DL3013`, `DL3018` (`outside-limit`): ignored because Dependabot
  does not bump OS-level `apt-get`, `pip`, or `apk` package pins inside
  Dockerfiles.
- `trustedRegistries`: restricts image pulls to `docker.io`, `ghcr.io`, and
  `mcr.microsoft.com`.

## Defaults, extensions and overrides

CI (`check-static-analysis` in `ci-workflows`) always reads this
`.hadolint.yaml`, whatever a repository keeps itself. The commit hook
`standards-hadolint` reads a repository's own `.hadolint.yaml` or
`.hadolint.yml` instead of this one, so such a file changes the result of the
hook but not that of CI.

## Verification

`hadolint.test.sh` validates `.hadolint.yaml` structure and rules
unconditionally, and runs `hadolint --config .hadolint.yaml` against
`fixtures/good/Dockerfile` and `fixtures/bad/Dockerfile.txt` when `hadolint` is
installed.
