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

`ci-workflows` passes `.hadolint.yaml` at run time when a consuming repository
declares no `.hadolint.yaml` / `.hadolint.yml` of its own. Hadolint reads a
single config file, so a repository-local `.hadolint.yaml` replaces this policy
whole.

## Verification

`hadolint.test.sh` validates `.hadolint.yaml` structure and rules
unconditionally, and runs `hadolint --config .hadolint.yaml` against
`fixtures/good/Dockerfile` and `fixtures/bad/Dockerfile.txt` when `hadolint` is
installed.
