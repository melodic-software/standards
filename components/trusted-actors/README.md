# Trusted actors

`trusted-actors.json` is the one list of GitHub accounts that may start an
automation run and whose text an automation lane may read. We trust organization
members and our own apps and bots. Several lanes also trust an account that
GitHub shows as the repository's owner or as a member of the organization,
without an entry here. To stop a person, remove the membership too. The triage,
investigation and work lanes also read an issue that an outsider opened, as
GitHub shows it. An outside third party is on the list only when the owner
approved it. Add every organization member on the day they join, because a
workflow token cannot look up private membership. Lanes match on `id`, never on
`login`: a login can be renamed or re-registered, a user id cannot.
`trusted-actors.schema.json` is the structural contract.

Lanes read the list from this repository's `main` (a standards checkout, or the
token broker). The sync delivers copies only to a test fixture in
`claude-code-plugins` and to `.github/governance-verify/trusted-actors.json` in
`github-iac` for governance verification; neither copy is read by any automation
lane. The lanes never read a target repository's own synced copy, so no
repository can add an account to the list for its own lanes. A copy under
`.github/standards/trusted-actors/` that an earlier sync left in a repository is
no longer updated.

## Changing the list

This is a lane-power file: adding an account lets its text steer a lane that
holds write credentials. It also lets the central merge job merge the account's
reviewed pull requests ([what it needs](../../distribution/README.md#dependabot-merges)).
A human reviews and merges every change; no lane or bot merges one.

To add an account, append one entry. Take `id` from the API, not from the
profile page:

```sh
gh api users/<login> --jq '[.id, .login, .type]'
```

URL-encode the brackets of an App bot login (`dependabot%5Bbot%5D`). `kind` is
`bot` when `type` is `Bot` or when an agent signs in as the account (`cursoragent`
is a `User` account listed as `bot`), and `human` for a person. A lane that grants
extra power to listed humans, such as `pr-run-plugin-evals`, so excludes agent
identities.

Keep `github-actions[bot]` off the list: every workflow can post as that account,
also one that copies an outsider's text.

`dependabot[bot]` is listed although its pull requests quote release notes from
outsiders. The agent job that reads them has no write token
([automation policy, section 1](https://github.com/melodic-software/ci-workflows/blob/main/docs/automation-policy.md#1-what-a-run-may-write));
only other jobs of the lane hold one.

`chatgpt-codex-connector[bot]` (id 199175422) is absent because a stranger might
make it post text they chose. The unblock lane works its review threads only when
an organization member, a person on the list or one of our own bots asked for the
review.

## Runtime helper (`trusted-actors-runtime`)

`trusted-actors-core.mjs` provides the canonical zero-dependency parser (`STANDARDS_LIST_PATH`, `trustedListPath`, `readRawTrustedActors`, `parseTrustedList`, `loadTrustedList`) distributed via the `trusted-actors-runtime` component in `distribution/sync-manifest.yml` to `melodic-software/ci-workflows` and `melodic-software/claude-code-plugins` (separate from the data-only `trusted-actors` component). Consumers still read `trusted-actors.json` from a `standards` checkout at runtime.
