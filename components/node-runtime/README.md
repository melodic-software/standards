# Node runtime

`engines` in the `package.json` of a repository decides its Node version: `^24` allows Node 24 only, and CI reads it with `node-version-file: package.json`.

Two repositories pin an exact version in their own `.node-version` and move it with their own version-bump policy:

- `ci-workflows`, for the jobs of its actions and reusable workflows.
- `dotfiles`, for the machines. mise and the Windows installer read it.

This component still copies the [`.node-version`](../../.node-version) of this repository to the repositories whose CI reads it. It goes when the last of them reads `package.json`.
