# npm config

The organization-wide npm settings. The exported payload is the root-canonical
[`.npmrc`](../../.npmrc), which npm reads from the
[folder of the package it works on](https://docs.npmjs.com/cli/configuring-npm/npmrc#per-project-config-file).

[`ignore-scripts=true`](https://docs.npmjs.com/cli/using-npm/config#ignore-scripts)
stops a dependency from running code while npm installs it. It also stops
scripts of the repository's own `package.json`. Before you enroll a repository,
check that it does not rely on them:

- `prepare` no longer runs on `npm ci`. Run `npm run prepare` instead.
- `pre<name>` and `post<name>` scripts no longer run with `npm run <name>`. Call
  them from the `<name>` script itself.
- A dependency that needs its install script stays unbuilt. The lockfile marks
  each one with `hasInstallScript`.
- If its CI selects jobs by changed path, the filter of each npm job must list
  `.npmrc`. Otherwise a sync that changes only this file skips those jobs.
