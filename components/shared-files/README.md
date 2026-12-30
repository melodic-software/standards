# Shared files

Fetches files from their home repository at a recorded commit, into a folder that Git ignores, for
[ADR 0012](https://github.com/melodic-software/standards/blob/main/docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md).
It needs Git and Node, and no packages.

## Set up a repository

1. Write `shared-files.json` with the `homes`.
2. Decide [who brings the tool](#how-a-repository-gets-the-tool). Only for the copied starter: add
   `tool` to the list, and copy [`shared-files.mjs`](shared-files.mjs) beside it.
3. Add `/.shared-files/` to the `.gitignore` beside it.

```json
{
  "tool": {
    "repository": "https://github.com/melodic-software/standards",
    "commit": "<commit>",
    "path": "components/shared-files/fetch-shared-files.mjs"
  },
  "homes": [
    {
      "repository": "https://github.com/melodic-software/tools",
      "commit": "<commit>",
      "to": ".shared-files/tools",
      "paths": ["libraries/design-system"]
    }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `tool` | Only beside a copied `shared-files.mjs`: the tool that it starts. Without the starter, leave it out |
| `repository` | Address of the home. A private home uses the login that Git or `gh` has; never put one here |
| `commit` | Full commit ID on the home's default branch |
| `to` | Folder for the files. They keep the paths they have in the home |
| `paths` | Files and folders to fetch; `"."` is everything. Links, submodules and tracked `node_modules` or `__pycache__` files are refused |
| `digest` | Optional. SHA-256 of the fetched files, as the tool prints it. When present, it must match |

## Commands

| Command | Use |
| --- | --- |
| `node shared-files.mjs` | Fetches what is not there yet. Needs no network when all is there |
| `node shared-files.mjs check-files` | Before other work: fails when a file is missing, old or edited. Fetches none of them, and needs a network only when the tool itself is not there yet |
| `node shared-files.mjs check-commits` | In CI: fails when a commit is not on its home's default branch, or when the copied `shared-files.mjs` differs from the original |
| `node shared-files.mjs changes <ref>` | Shows the diffs for the files and tool named by the working list and the list at `<ref>` |
| `node shared-files.mjs update` | Records the latest default branch commit only where listed files changed and updates an unedited starter with the tool. A home with a `digest` stays as it is. When it is behind, the command says so: review its files, then record both by hand |

Reviewers run `changes` on `main` so the trusted tool shows changes to the tool itself.

After `update`, run `node shared-files.mjs` to fetch the files. In CI, a private home needs
`GH_TOKEN` with read access to it.

## When something is wrong

- **You edited a fetched file.** The tool stops and names the file. Make the change in the home,
  then delete the folder and fetch again. `node_modules` and `__pycache__` in it do not count as edits.
- **A fetch fails or is stopped.** The old files stay. New ones replace them only when all are there.
- **The tool itself does not start.** Delete `.shared-files/.tool`; the next run fetches it again.
- **Search does not find the files.** Search tools skip what Git ignores: use `rg --no-ignore`.

## How a repository gets the tool

Prefer the way that copies nothing. A repository that takes its Git hooks from `default.yaml` of
[Lefthook](../lefthook/README.md) runs this for the list in its top folder:

```bash
lefthook run shared-files
```

It is the same command in every shell, and it works in a fresh clone, because Lefthook first fetches
the shared hooks with the tool. For another command, or a list in another folder, start the tool from the
checkout that Lefthook keeps:

```bash
node "${STANDARDS_DIR:-$(git rev-parse --git-path info/lefthook-remotes/standards-main)}/components/shared-files/fetch-shared-files.mjs" update
```

In a workflow, use the action `melodic-software/ci-workflows/.github/actions/download-shared-files`.
Both take the tool from `main`; the files still come from the recorded commit.

Where neither exists, copy the starter. `shared-files.mjs` reads the tool from Git at the recorded
commit, so each repository chooses when to take a new version, and the same command works on every
machine and in CI. Ways that do not work:

| Way | Why not |
| --- | --- |
| `gh` extension | Installed on each machine and runner, at one version for all repositories |
| npm dependency from Git | Installs all of this repository, and stops at its `prepare` script |
| `git archive --remote` | GitHub refuses it with HTTP 422 |
| `gh api` in a script line | Needs a login for public files and a network on every run |

A dishonest tool can report its own commit as merged, and GitHub serves the commits of a fork under
the address of the original repository. So the shared checks of `ci-workflows`
(`download-shared-files`) run `check-commits` on every pull request with the tool from `main`. Do not
run the recorded tool with a token on code from outsiders.

## Ownership

Owner: the standards maintainers. Existing fetchers move to this tool one repository at a time. To
undo a change, revert it in the home: the next daily sync records that commit. A pull request of the
sync cannot record an earlier commit.
