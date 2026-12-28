# Source syntax

Reads tracked shell, JavaScript and JSON files with the parser of each language, for checks that run before a pull request on a computer without linters. It needs Git, Node and Bash, and no packages.

```sh
node components/source-syntax/check-source-syntax.mjs '*.sh' '*.mjs' '*.json'
```

Each argument is a [Git pathspec](https://git-scm.com/docs/gitglossary#Documentation/gitglossary.txt-pathspec), and `*` also matches folders. It fails when a file cannot be parsed, when a pathspec matches no tracked file, and when a file has no parser here. It finds only syntax errors; `shellcheck` and Biome judge the code in CI.

## Admission evidence

- **Live consumers:** `scripts/pre-pr-check.sh` in `.github`, `songwriting` and `pr-pipeline-sandbox`, each of which had its own copy of these loops.
- **Owner and outcome:** the standards maintainers. A syntax error stops a pull request before it is opened. To roll back, revert it here; the next daily sync records that commit.
- **Delivery boundary:** fetched at a recorded commit with [`shared-files`](../shared-files/README.md), because the check runs before any linter is installed.
- **Alternatives and overlap:** `gh preflight` and the hooks need tools that a bare checkout lacks. `bash -n` and `node --check` take one file at a time and accept an empty list.
- **Legal and security fit:** first-party, no packages, no network. It parses files and never runs them.
