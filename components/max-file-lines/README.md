# Max file lines

Organization-wide file-length policy ([`policy.json`](policy.json)), JSON schemas ([`policy.schema.json`](policy.schema.json), [`repository-config.schema.json`](repository-config.schema.json)), and zero-dependency checker ([`check-max-file-lines.mjs`](check-max-file-lines.mjs)). The checker compares each changed file with the merge base, so no repository keeps a list of its oversize files.

## What blocks

| File, compared with the merge base | Result |
| --- | --- |
| New and over the cap | Fails |
| Crosses the cap | Fails |
| Already over the cap and grew | Fails |
| Already over the cap, same size or smaller | Passes |
| Passes only because the change raises or removes an override, raises the repository default, or (for an existing file) adds a generated-file header, moves it to an excluded path or makes it read as binary | Fails |

An exclusion that the change adds to `.github/max-file-lines.json` fails by itself and excuses no file. A renamed file (`git diff --find-renames`) keeps its base size.

## Large files

A change may not add a Git object over `maxBytes` (10 MiB), because every version of it stays in the history and in every clone. This covers every kind of file, also in the folders that the line cap excludes. A file in Git LFS counts with its pointer. A moved file passes. `--base-ref` judges commits, and `--files` judges what is staged.

GitHub [warns at 50 MiB and refuses a file over 100 MiB](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github), but only at the push, when the file is already in a commit.

## Policy contract (`policy.json`)

- **Default cap:** `defaultMaxLines`, for every text file that is not excluded. With `--base-ref`, an untracked file counts too unless Git ignores it.
- **Exclusions:** `excludeGlobs`, `excludeExtensions`, `generatedHeaderPatterns` (matched in the first 5 lines), and files with a NUL byte near the start, except UTF-16 text with a byte order mark.
- **Exclusions for one repository:** `repositoryExclusions`, each with a reason. Only for content that nobody edits by hand and that cannot carry a generated-file header.
- **Exclusions from `maxBytes`:** `maxBytesExclusions`, in the same shape. An exclusion from the line cap does not count here.
- **Overrides:** `overrides` lower the cap for specific paths, optionally for one repository with `repo: "owner/repo"`. The lowest matching `maxLines` wins.

A repository may add `.github/max-file-lines.json` to lower `defaultMaxLines` or add lower `overrides`. It cannot raise a cap above the org default. `excludeGlobs` entries that the base already has keep working; a new one belongs in `repositoryExclusions`. `ratchets` entries are still accepted but have no effect: delete them.

## Usage

```sh
node components/max-file-lines/check-max-file-lines.mjs --root . --base-ref origin/main
node components/max-file-lines/check-max-file-lines.mjs --files -- path/to/staged-file
```

- `--base-ref <ref>` compares the working tree with the merge base of `<ref>` and `HEAD`, or with the tip of `<ref>` when the clone has no merge base (the run then says so).
- `--files` compares the staged content of the named files with `HEAD`. The `standards-max-file-lines` job in the [Lefthook lint slices](../lefthook/README.md) runs it. During a merge, a file fails only if it fails against both parents.
- With neither, the checker lists every tracked file over its cap and exits 0.
- `--mode advisory` always reports without failing, `--repo owner/repo` names the repository for repo-scoped org overrides and exclusions (default: the `origin` remote), and `--json` prints structured output.

Every run ends with its effective mode, its base, and the finding count.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (blocking in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:max-file-lines` and `npm run lint:max-file-lines`) and `melodic-software/ci-workflows` (`run-checks.yml` consumer).
- **Owner and outcome:** Owned by `melodic-software/standards`. New files stay within the cap and existing oversize files can only shrink. Rollback removes `components/max-file-lines/`, the `standards-max-file-lines` hook jobs and script, and the `package.json` / CI entries.
- **Delivery boundary:** Policy JSON, schemas, and zero-dependency Node ESM checker live in `standards`; reusable CI execution lives in `ci-workflows`.
- **Alternatives and overlap:** The `context-budget` and `max-workflow-lines` rules of [`policy-ratchets`](../policy-ratchets/README.md) enforce tighter byte and line ceilings specifically on always-loaded instruction files (`AGENTS.md`, `CLAUDE.md`), CI prompts, and workflows; `max-file-lines` governs all remaining source and configuration files org-wide without duplicating language-specific linter rules.
- **Operational fit:** Read-only, with no network calls. Staged mode took about 0.45 s for 20 oversize files in `claude-code-plugins`, within the [hook budget](../check-defaults/README.md#git-hook-budget). Replayed over the last 20 merges each of `standards`, `ci-workflows` and `provisioning`, it failed 5 in `provisioning`, all growth of files already over the cap.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-max-file-lines.test.mjs` runs the checker against real git repositories for each row of the table above, and applies the stated fix to code, tests, documents and data to prove that it clears the check. `components/lefthook/lefthook-srp.test.sh` runs the hook job.
