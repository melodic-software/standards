# Lefthook v2 SRP Remotes

Composable, zero-copy Lefthook v2 [remotes](https://lefthook.dev/configuration/remotes/)
split by single responsibility so consumers pick only the slices they need:

| Slice | Concern | Behavior |
| --- | --- | --- |
| `components/lefthook/security.yaml` | Secret scanning (`gitleaks --staged --redact`) | Strictly check-only; never skipped by remote config. |
| `components/lefthook/format.yaml` | Pure cosmetic auto-formatting (`shfmt`, `gofmt`, `biome format`, `ruff format`, `markdownlint-cli2 --fix`) | Flat jobs mutating whitespace/style only with `stage_fixed: true` (kept flat for consumers with `parallel: true`). |
| `components/lefthook/format-grouped.yaml` | Parallel `standards-format` group for `piped: true` consumers | Runs the same disjoint formatters in parallel inside one group before subsequent lint groups (note Lefthook defers `stage_fixed` until group completion). |
| `components/lefthook/lint.yaml` | Deterministic local linting (`editorconfig-checker`, `typos`, `exec-bit`, [`max-file-lines`](../max-file-lines/README.md), `yaml-parse`, `actionlint`, `shellcheck`, `biome lint`, `ruff check`) | Flat check-only jobs. |
| `components/lefthook/lint-grouped.yaml` | Parallel `standards-lint` group for `piped: true` consumers | Runs the same check-only linters in parallel inside one group after formatting finishes. |
| `components/lefthook/comment-lint.yaml` | Policy-gated comment hygiene on changed lines (`comment-lint.sh`) | Check-only; reads `<conventions>/comment-policy.yaml` and `.org.yaml`. |
| `components/lefthook/guardrails.yaml` | Commit subject convention (`commit-msg`) plus secret and machine-path content scans (`pre-commit`, `pre-push`) | Strictly check-only. |

## Usage

```yaml
min_version: "2.0.5"
assert_lefthook_installed: true
glob_matcher: doublestar
remotes:
  - git_url: https://github.com/melodic-software/standards
    ref: main
    refetch_frequency: 24h
    configs:
      - components/lefthook/security.yaml
      - components/lefthook/format.yaml
      - components/lefthook/lint.yaml
      - components/lefthook/comment-lint.yaml
      - components/lefthook/guardrails.yaml
```

## Setup on a fresh clone

Where `package.json` has a `prepare` script, run `npm ci && npm run prepare`: `ignore-scripts=true` in `.npmrc` stops `npm ci` from installing the hooks. Everywhere else, run `lefthook install`. `repos-sync` from `melodic-software/dotfiles` runs `lefthook install` in the clones under the ghq root.

## Missing tools

Every job except `standards-gitleaks` follows [`lib/missing-tool.sh`](lib/missing-tool.sh). An agent session (`CLAUDECODE=1` or `AI_AGENT` set) fails with what to install. A person gets one notice and the job passes, because CI runs the same check. `git -c checks.skipmissing=<tool>[,<tool>] commit` skips the jobs of a tool that is missing.

The secret scans are stricter:

- `standards-gitleaks` fails for everyone without `gitleaks`, whatever `checks.skipmissing` says.
- The guardrails content scan falls back to its own patterns without `gitleaks`, and an agent cannot skip it when `bash` is missing.

## Shell files

The shell jobs check `*.sh`, `*.bash`, and files with no extension whose first line is an `sh`, `bash` or `dash` shebang. [`lib/shell-files.sh`](lib/shell-files.sh) holds that rule. It matches the one of the ci-workflows `shellcheck` and `shfmt` actions, so change both together. The `-extensionless` jobs need `glob_matcher: doublestar` to reach a folder with a dot in its name.

## Extensibility and Overrides

- Every slice declares **zero top-level keys** and **zero `skip:`** rules so consumer
  `lefthook.yml` settings remain authoritative.
- Every job carries a stable `name:` and granular `tags:` (`security`, `format`, `lint`,
  `comments`, `comment-lint`, `guardrails`, `commit-msg`, `content-scan`,
  `shell`, `go`, `js`, `python`,
  `markdown`, `actions`, `yaml`, `spelling`, `editorconfig`, `exec-bit`, `max-file-lines`, and tool names).
  Consumers opt out via `exclude_tags` or an untracked `lefthook-local.yml`.
- Scripts read the consumer's own root config when present (or layer via repeated
  `--config` for `markdownlint-cli2` and `typos`) and fall back to this repository's
  canonical configs in the fetched remote.
- `.NET` formatting (`dotnet format`) remains CI-only to preserve the `<=3s` local hook budget.
