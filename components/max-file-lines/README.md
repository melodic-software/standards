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

## Policy contract (`policy.json`)

- **Default cap:** `defaultMaxLines`, for every tracked text file that is not excluded.
- **Exclusions:** `excludeGlobs`, `excludeExtensions`, `generatedHeaderPatterns` (matched in the first 5 lines), and files with a NUL byte near the start, except UTF-16 text with a byte order mark.
- **Exclusions for one repository:** `repositoryExclusions`, each with a reason. Only for content that nobody edits by hand and that cannot carry a generated-file header.
- **Overrides:** `overrides` lower the cap for specific paths, optionally for one repository with `repo: "owner/repo"`. The lowest matching `maxLines` wins.

A repository may add `.github/max-file-lines.json` to lower `defaultMaxLines` or add lower `overrides`. It cannot raise a cap above the org default. `excludeGlobs` entries that the base already has keep working; a new one belongs in `repositoryExclusions`. `ratchets` entries are still accepted but have no effect: delete them.

## Usage

```sh
node components/max-file-lines/check-max-file-lines.mjs --root . --base-ref origin/main
node components/max-file-lines/check-max-file-lines.mjs --files -- path/to/staged-file
```

- `--base-ref <ref>` compares the working tree with the merge base of `<ref>` and `HEAD`, or with the tip of `<ref>` when the clone has no merge base (the run then says so).
- `--files` compares the staged content of the named files with `HEAD`. The `standards-max-file-lines` job in the [Lefthook lint slices](../lefthook/README.md) runs it. During a merge, a file fails only if it fails against both parents.
- With neither, the checker lists every file over its cap and exits 0.
- `--mode advisory` always reports without failing, `--repo owner/repo` names the repository for repo-scoped org overrides and exclusions (default: the `origin` remote), and `--json` prints structured output.

Every run ends with its effective mode, its base, and the finding count.

## Admission evidence

- **Live consumer:** `melodic-software/standards` (blocking in `.github/workflows/pr-require-checks.yml` `check-policies` via `npm run test:max-file-lines` and `npm run lint:max-file-lines`) and `melodic-software/ci-workflows` (`run-checks.yml` consumer).
- **Owner and outcome:** Owned by `melodic-software/standards`. New files stay within the cap and existing oversize files can only shrink. Rollback removes `components/max-file-lines/`, the `standards-max-file-lines` hook jobs and script, `.github/max-file-lines.json`, and the `package.json` / CI entries.
- **Delivery boundary:** Policy JSON, schemas, and zero-dependency Node ESM checker live in `standards`; reusable CI execution lives in `ci-workflows`.
- **Alternatives and overlap:** `components/context-budget/` enforces tighter byte and line ceilings specifically on always-loaded instruction files (`AGENTS.md`, `CLAUDE.md`), CI prompts, and workflows; `max-file-lines` governs all remaining source and configuration files org-wide without duplicating language-specific linter rules.
- **Operational fit:** Read-only, with no network calls. Staged mode took about 0.45 s for 20 oversize files in `claude-code-plugins`, within the 3-second hook budget. Replayed over the last 20 merges each of `standards`, `ci-workflows` and `provisioning`, it failed 5 in `provisioning`, all growth of files already over the cap.
- **Upstream health & legal/security fit:** First-party Node standard-library script with zero third-party dependencies.
- **Update path:** Maintained in-repo; no external dependency root.
- **Verification:** `check-max-file-lines.test.mjs` runs the checker against real git repositories for each row of the table above, and applies the stated fix to code, tests, documents and data to prove that it clears the check. `components/lefthook/lefthook-srp.test.sh` runs the hook job.

## Enforcement rollout

Whether a repository blocks is decided by the `mode` that `ci-workflows` passes. Its `auto` mode blocks only where `.github/max-file-lines.json` exists, so keep that file until `auto` blocks whenever a base is available.
