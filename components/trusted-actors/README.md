# Trusted actors

`trusted-actors.json` is the one list of GitHub accounts whose text may reach
the prompt of an automation lane that holds a write token. Each lane reads the
list and drops every comment, review, and body written by an account not on it.
Lanes match on `id`, never on `login`: a login can be renamed or re-registered,
a user id cannot. `trusted-actors.schema.json` is the structural contract.

Lanes read the list from this repository's `main` (a standards checkout, or the
token broker). The sync delivers it only to a test fixture in
`claude-code-plugins`, which no lane reads. The lanes never read a repository's
own copy, so no repository can add an account to the list for its own lanes. A
copy under `.github/standards/trusted-actors/` that an earlier sync left in a
repository is no longer updated. How the lanes use the list is in the
[pr-pipeline convention](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/conventions/pr-pipeline/README.md).

## Changing the list

This is a lane-power file: adding an account lets its text steer a lane that
holds write credentials. A human reviews and merges every change; no lane or bot
merges one.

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

`github-actions[bot]` is absent on purpose: a canary test posts as that account
to prove untrusted text is dropped. Keep it off the list.

`chatgpt-codex-connector[bot]` (id 199175422) is absent until a live test shows
that a commenter with no write access and no linked Codex account cannot make it
reply. If one can, a stranger could have a trusted bot post text they chose.
