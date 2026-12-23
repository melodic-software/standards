# Let our own and official vendor actions float, and pin the rest by commit

Common advice is to pin every GitHub Action to a full commit SHA. We require that only for publishers outside our own organization and a short list of official vendors. Our own actions and reusable workflows are called at a moving `@main`, and actions published by GitHub, Microsoft, Anthropic and OpenAI may use the vendor's major tag. A pin on our own code stops nothing that a merge to `ci-workflows` could not already do, and it has to be moved constantly.

## Considered options

- **Pin our own actions too.** The earlier approach in `claude-code-plugins`. It needed a daily repin workflow, a release App token and a daily pull request.
- **Pin official vendors too.** We accept these vendors as trusted publishers. The accepted risk is that a major tag can move between two runs.
- **Use exact version tags for vendors.** Dependabot would open a pull request for every patch release that the major tag already carries.

## Consequences

- A merge to `ci-workflows` reaches repositories that call its reusable workflows at `@main` on their next run, with no review there, so the pull request rules and checks in `ci-workflows` are the gate. Our actions recorded in a sync target's `actions.lock` wait for its next standards sync pull request. This repository is not a sync target, so its own entry moves in an ordinary pull request.
- `ci-workflows` is the exception. Its GitHub settings, managed in `github-iac`, require a full commit SHA for every action it uses, vendors included, because every other repository's CI runs its code.
- zizmor also accepts a SHA on a vendor action, so finding one does not mean the policy changed.
