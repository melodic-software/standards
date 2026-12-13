# Supply chain

## Design

- Allow generated pages to load widely used libraries from a CDN when a local fallback exists; forbidding it adds friction that is not worth its cost.

## Design and build

- Adopt only official, trusted, actively maintained and secure dependencies and tools, vetted before they go into provisioning. Prefer official or self-built tooling over third-party extensions, and leave official vendor integrations unchanged unless there is a concrete need.

## Review

- Hold any diff that changes a workflow trigger, permissions, trusted-actor logic or token requests for a security review pass before merge.

## Review and operate

- Check that a package carries registry provenance before accepting an update, and find out why when it is missing.
- In a public repository, make sure no credential can be obtained from CI runs, logs, artifacts or caches; check variable, secret and fork exposure.

## Operate

- Let owned code and official vendors float to latest, directly or through a version lock that an auto-merged update moves soon after each release. Updates to a CLI or app published by its official vendor (GitHub, Microsoft, Docker, Anthropic, OpenAI) take a 1-day cooldown and merge automatically once release verification and CI pass; the binding [fast track](https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md#fast-track) names which ones, and a major still gets an automated review. Never skip verification: a release whose checksum, signature or attestation fails, or that lacks an attestation the pinned release carried, waits for review. Pin all other third-party code and keep those pins moving through automated updates with cooldowns (3 days by default); only a GitHub-reviewed global security advisory covering the pinned version skips the cooldown, never an unreviewed or repository-only advisory.
- Fix dependency vulnerabilities right away in every repository, auto-applying safe patch and minor updates.
