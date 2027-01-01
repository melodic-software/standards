# Gitleaks

Secret scanning with [Gitleaks](https://github.com/gitleaks/gitleaks). The
policy is the root-canonical [`.gitleaks.toml`](../../.gitleaks.toml), which
its readers fetch from this repository at run time (it is not synced). It
inherits Gitleaks' maintained default ruleset and adds rules for GitHub App
installation tokens in the classic and stateless formats and for Claude OAuth
tokens (`sk-ant-oat…` and `sk-ant-ort…`), but no repo-specific allowlist.

## Two layers

Two scans look for secrets, each with its own rules. An exception for one does
nothing for the other.

| | Gitleaks scan | Guardrails content scan |
| --- | --- | --- |
| Rules | [`.gitleaks.toml`](../../.gitleaks.toml) | [`gitleaks-content.toml`](../lefthook/guardrails/gitleaks-content.toml), with the same secret patterns in [`secret-patterns.sh`](../lefthook/guardrails/secret-patterns.sh) for the content it scans without Gitleaks |
| Git hook | `standards-gitleaks` at pre-commit ([`security.yaml`](../lefthook/security.yaml)) | `standards-pre-commit-content` and `standards-pre-push-content` ([`guardrails.yaml`](../lefthook/guardrails.yaml)) |
| CI | the ci-workflows `gitleaks` action | the ci-workflows actions `publish-verified-commit`, on an agent's patch before it is committed, and `check-machine-paths`, which applies only the home folder rule to every tracked text file |
| `gitleaks:allow` and `.gitleaksignore` | clear a finding | ignored |
| Verified false positive | `gitleaks:allow false-positive: <why>` in a comment on that line, or a `.gitleaksignore` fingerprint with `# false-positive: <why>: <link to the evidence>` directly above it | [change the text](../lefthook/guardrails/README.md#clearing-a-content-scan-finding) |

A broadly valid policy change goes upstream; a genuinely different Gitleaks
policy is the complete override below, which the content scan does not read.

## Defaults, extensions and overrides

The ci-workflows `gitleaks` composite and this repository's lefthook remote (`components/lefthook/security.yaml`) read this file at run time. Gitleaks reads one config, so a repository's own file replaces this one whole; with none, the readers pass this file (`--config`).

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | this file alone |
| Extension | per-finding suppressions: `gitleaks:allow` and `.gitleaksignore` | this file plus the suppressions |
| Complete override | its own root `.gitleaks.toml` (it may `[extend] useDefault = true` to keep Gitleaks' default rules) | that file alone; nothing here applies |

Gitleaks' `[extend] path` resolves relative to the directory Gitleaks runs in, not to the config file ([README](https://github.com/gitleaks/gitleaks/blob/master/README.md)), and this file sits at a different path under each reader, so a repository file cannot extend this one portably; a repository that needs this file's rules plus its own copies this file's rules into its own config.

## Execution contract

`ci-workflows` owns reusable Gitleaks installation and execution. Its scans
must fail closed when installation, configuration, scanning, or report parsing
fails, and must redact detected values from logs and reports. A consumer that
chooses repository-history coverage must:

- check out with [`fetch-depth: 0`](https://github.com/actions/checkout#fetch-all-history-for-all-tags-and-branches);
- prove `git rev-parse --is-shallow-repository` returns `false`; and
- run the ci-workflows [`gitleaks` action](https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/gitleaks/action.yml)
  with `scan-mode: git` and `log-opts` `--all` in its `options-json`. It also
  scans what each merge commit adds.

A local scan is `gitleaks git --log-opts="--remerge-diff --all"`. Without
[`--remerge-diff`](https://git-scm.com/docs/git-log#Documentation/git-log.txt---remerge-diff)
it misses what a merge commit adds, and with it only merges of two branches are covered.

Git's [`--all` revision set](https://git-scm.com/docs/git-rev-list#Documentation/git-rev-list.txt---all)
covers `HEAD` and every ref under `refs/`. A remote ref that the origin does not
advertise or the checkout does not fetch into a local ref cannot be scanned, so
the workflow's fetch refspec must cover every remote ref in the declared scope.
A working-tree scan is not a substitute for repository-history coverage.

Keep Gitleaks as the single organization-default secret scanner. Upstream
[describes it as feature complete](https://github.com/gitleaks/gitleaks),
with future releases focused on security fixes, so reassess it when any of the
following occurs:

- required security fixes stop arriving;
- the maintained default rules cannot cover a required secret class; or
- a maintained successor has compatible configuration, materially better
  detection, and enough operational evidence to satisfy the third-party review
  criteria.

The named successor is [Betterleaks](https://github.com/betterleaks/betterleaks),
by the author of Gitleaks. Its
[version 2](https://github.com/betterleaks/betterleaks/blob/main/docs/v2_migration.md)
does not load `.gitleaks.toml` or `.gitleaksignore` by itself, needs new ignore
fingerprints, replaces the `dir` command, `--log-opts` and the JSON report, and
removes the report templates that [`findings.tmpl`](findings.tmpl) is written for, so
it is not compatible with this setup. No independent comparison of the two was found.
Compare them on planted secrets by 2027-03-31, a date of our own choice.
Run Betterleaks with `--validate=false --analyze=false` and without `-v`, which can
send a secret that it finds to the provider.

Third-party scanner and action review must apply
[GitHub's secure-use guidance](https://docs.github.com/en/actions/reference/security/secure-use):
verify the owner and source repository, audit source and the release or install
path, minimize permissions and secret/network exposure, and pin the reviewed
code to a full commit SHA and release artifacts to exact versions and verified
checksums. Review the applicable
[OpenSSF Scorecard checks](https://github.com/ossf/scorecard/blob/main/docs/checks.md)
as individual risk signals, including maintenance, code review, security policy,
known vulnerabilities, pinned dependencies, and signed releases; an aggregate
score never substitutes for that review and there is no approval threshold.
When provenance is available, verify the artifact, signature, builder identity,
and build parameters against documented expectations following
[SLSA's artifact-verification guidance](https://slsa.dev/spec/v1.2/verifying-artifacts).

Replace the default scanner through a reviewed migration; do not operate a
second permanent scanner for the same concern.

`gitleaks.test.sh` constructs secret-shaped input only at runtime, proving a
detection, output redaction, and the native pragma without committing a
token-like literal. `fixtures/` contains only a clean contract sample.
