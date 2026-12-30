# Dependabot-policy threat model

This model covers the read-only analyzer in
[`dependabot-policy.mjs`](dependabot-policy.mjs), its central and repository
schemas, and the `dependabot.yml` and exception configuration it evaluates,
plus the [`automerge-lockstep.mjs`](automerge-lockstep.mjs) check that the
ci-workflows auto-merge reusable reads `policy.json` as SSOT under a reviewed
runner-policy contract. GitHub's Dependabot service and the package ecosystems it updates are external
systems. Their behavior is modeled where it crosses this analyzer's boundary,
but this component does not operate or attest to them.

The model was last reviewed for schema version 3 of `policy.json`.

The model follows the [component threat-model contract](../../docs/component-lifecycle.md#threat-model).

## Security objectives and assets

- Every dependency-update entry batches related bumps, soaks new releases, and
  caps open pull requests, so bot-pull-request bursts cannot exhaust CI
  capacity.
- The soak (`cooldown`) is never silently dropped below the minimum, so a
  compromised or yanked release is caught before adoption while security
  updates still bypass it. The only exemption is the named `fastTrack` list.
- The exception inventory cannot become a blanket bypass or outlive the
  condition it records.
- Findings fail the CI gate clearly without modifying `dependabot.yml`.

The protected assets are CI capacity and review throughput, the supply-chain
soak window, and the integrity of the exception inventory.

## Actors and trust boundaries

- A repository maintainer changes `.github/dependabot.yml` and the exception
  file and reviews findings.
- A pull-request contributor may control both files.
- Standards maintainers review the central policy values and both schemas,
  including the approved-reason and waivable-rule sets.
- GitHub's Dependabot service later reads the accepted `dependabot.yml`. That
  behavior crosses an external boundary.

Checked-in `.github/dependabot.yml`, `.github/dependabot-policy.json` and the
workflow files are untrusted subjects of the audit. The distributed `policy.json` and both schemas
are trusted only at their reviewed Git revision.

## Data flow

1. The caller selects a repository root, the central policy, an optional
   exception file path, and optionally the repository's full name.
2. The pinned YAML parser preflights the central policy, the exception file, and
   both schema JSON files with unique object members required; `JSON.parse`
   remains the JSON syntax authority. Ajv then validates the policy and the
   exception file against strict Draft 2020-12 schemas. A missing exception file
   yields an empty, most-strict exception set.
3. The analyzer parses `.github/dependabot.yml` with aliases and merge keys
   disabled, strict parsing, and unique keys required.
4. For each `updates` entry it checks the schedule interval, cooldown floor,
   groups requirement, and pull-request cap, and it confirms every declared
   exception is consumed by an entry that actually violates the waived rule.
   Given the repository's name, it also confirms that an `updates` entry covers
   the directory of each `autoMerge.reviewOnly` entry of that repository. It
   compares the two files and does not look for the directory itself.
5. Without a `dependabot.yml`, a repository in `actionsOnlyRepositories` passes
   when the standards sync moves every external `uses` in its workflow and
   action files. The analyzer parses them with the same limits.
6. Findings and the process exit status cross back to CI. No configuration file
   or Dependabot setting is changed.

## Threats, controls, and evidence

| Threat | Control | Executable evidence |
| --- | --- | --- |
| An update entry opens one pull request per dependency and floods review and CI. | Every entry must declare a groups block and keep the open-pull-request limit at or below the maximum. | The groups-missing and pr-limit-too-high cases in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| The supply-chain soak is dropped or shortened, so a compromised release is adopted immediately. | Each entry must set `cooldown.default-days` to at least the minimum; a missing or below-floor value is a finding. | The missing-cooldown and below-floor cases in [`cooldown.test.mjs`](cooldown.test.mjs). |
| A high-frequency schedule reintroduces the bot-burst the policy exists to prevent. | Each entry must schedule on the interval its ecosystem accepts ([the standard](README.md#the-standard)). Any other or absent interval is a finding unless a reasoned exception waives it. | The non-weekly-schedule, interval-override and `tracks-upstream-release` exception cases in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| A repository without a `dependabot.yml` starts to use an action that nothing updates. | Only repositories named in the reviewed `actionsOnlyRepositories` may lack the file, and every external `uses` there must be one that the standards sync moves. | The named-repository case in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| An exception becomes a blanket bypass or outlives its cause. | Exceptions are keyed to one entry, use an allowlisted reason with a justification, waive only named rules, and fail on an unused waiver or a missing entry. The pull-request cap is not waivable. | The exception-waive, unused-waiver, missing-entry, unknown-reason, unknown-waiver, and missing-justification cases in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| YAML or JSON ambiguity hides a different policy. | The parser requires unique keys and disables aliases and merge keys; duplicate JSON members are rejected before `JSON.parse`, per [RFC 8259 section 4](https://www.rfc-editor.org/rfc/rfc8259#section-4). A non-`version: 2` config is a finding. | The malformed-config, duplicate-member, and unsupported-version cases in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| The auto-merge reusable hardcodes a drifting `publisher-allowlist` default or stops delegating to the SSOT policy reader, so a dependency routed to AI review merges without review. | The lockstep fetches the reusable at `main` over the GitHub contents API (up to three attempts), requires its runner-policy contract, and fails on malformed YAML, missing SSOT delegation when static allowlists are omitted, or any non-empty hardcoded default that drifts from legacy `autoMerge.publishers`. | `npm run lint:dependabot-automerge-lockstep` in the `check-policies` CI job and [`automerge-lockstep.test.mjs`](automerge-lockstep.test.mjs). |
| A compromised or hijacked non-major release of a dependency in `autoMerge.ecosystems`, including one whose install script runs in CI, merges without AI review. | Dependencies skip AI review only when every update is non-major within `own`, `platform`, or `ecosystem` `trustTiers` ([merge tiers](README.md#merge-tiers-for-dependabot-pull-requests)), none a minor below 1.0 outside `own`, passes `CI Status`, and is not listed in `autoMerge.reviewOnly`; `community`, majors, minors below 1.0 outside `own`, and `reviewOnly` entries require a clean AI review and stay open without one. The owner's acceptance is under Residual and accepted risk. | The cooldown cases in [`cooldown.test.mjs`](cooldown.test.mjs) and the trust-tier and review-only-directory-unused cases in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs), `trustTiers` and `autoMerge.reviewOnly` in [`policy.json`](policy.json), and the gate tests in the ci-workflows reusable. |
| A compromised package reaches the token broker, or the jobs that hold cloud credentials, through a merge in `azure-iac` that no person looked at. | `reviewOnly` entries with `*` send every npm, NuGet and .NET SDK update there to the AI review, whatever its publisher or size. `.github/merge-paths.json` there keeps the deploy scripts and settings out of automatic merging, and a deploy starts by hand. | The infrastructure-repository case in [`dependabot-policy.test.mjs`](dependabot-policy.test.mjs). |
| A compromised release of a zero-cooldown dependency (`fastTrack` or zero-cooldown `trustTiers`: `own` and `platform`) lands with no soak by design. | No soak by design ([fast track](README.md#fast-track)); merge-tier gates, `CI Status`, and `reviewOnly` controls still apply, and the acceptance is under Residual and accepted risk. `dependabot-policy.mjs` requires every `cooldown.exclude` pattern to be in `fastTrack` for that ecosystem (plus `own` for `github-actions`) or a zero-cooldown `trustTiers` (`own`/`platform`) pattern for that ecosystem (excluding match-all `"*"`), requires `semver-major-days >= cooldownDays.major` on SemVer ecosystems, and rejects unsupported `semver-*-days` keys on the others (`github-actions`, `docker`) so Dependabot does not reject `.github/dependabot.yml` at runtime. | The match-all, fast-track, zero-cooldown trustTier, outside-fast-track, major-class, missing-major, and unsupported-semver-days cases in [`cooldown.test.mjs`](cooldown.test.mjs). |
| The analyzer floor and the patch class drift apart, so readers of `cooldownDays` and the analyzer enforce different soaks. | The analyzer refuses a policy whose `cooldownMinimumDays` differs from `cooldownDays.patch`. | The floor-differs case in [`cooldown.test.mjs`](cooldown.test.mjs). |
| A change weakens validation unnoticed. | The central and repository schemas reject unknown shapes and reasons; the runtime is exactly locked; CI runs the behavioral tests and then audits this repository. | [`policy.schema.json`](policy.schema.json), [`dependabot-policy.schema.json`](dependabot-policy.schema.json), [`package-lock.json`](package-lock.json), and the `check-policies` CI job. |

## Residual and accepted risk

- The analyzer checks policy shape, not dependency safety. It does not evaluate
  whether a specific bump is malicious; the cooldown soak, security-update
  bypass, the required `CI Status` check, and the AI review verdict on every
  review-tier pull request remain the controls for that. No person reads a
  Dependabot pull request before it merges: an auto-tier bump has only the
  cooldown and `CI Status`, and a compromised review-tier release that passes
  `CI Status` and the review merges too; see the
  [merge tiers](README.md#merge-tiers-for-dependabot-pull-requests). Having a
  person merge review-tier and major updates was considered and rejected by the
  owner: the AI review makes that call, and this risk is the accepted cost.
- Accepted risk: a malicious non-major release in `own`, `platform`, or
  `ecosystem` `trustTiers` across `autoMerge.ecosystems`
  (`github-actions`, `npm`, `pip`, `uv`, `nuget`, `dotnet-sdk`, `gomod`,
  `docker`) that outlasts its cooldown, passes `CI Status`, and is not in
  `autoMerge.reviewOnly` merges with no AI review, and its install script runs
  wherever CI installs it. A minor below 1.0 outside `own` is no longer part of
  this risk (owner decision 2026-12-23). A patch below 1.0 still is, although
  [Semantic Versioning](https://semver.org/#spec-item-4) promises no
  compatibility for it either.
- A security update that raises a third-party package below 1.0 to a new minor
  also waits for the review, so the fix lands later
  ([merge tiers](README.md#merge-tiers-for-dependabot-pull-requests)).
- Accepted risk: every `fastTrack` entry and zero-cooldown `trustTiers`
  (`own`, `platform`) pattern takes no cooldown when excluded in
  `dependabot.yml`. A compromised release that passes `CI Status` merges with no
  soak and, when its tier's `autoMergeUpdates` lists the update and
  `autoMerge.reviewOnly` does not, no AI review.
- Accepted risk: a `melodic-software/*` release below 1.0 takes the auto tier
  when only its second or third version component changes, so a compromised own
  minor release that passes `CI Status` merges with no review. For `ci-workflows`,
  reusable workflow callers run at the canary-promoted `@v1` tag while locked step
  actions advance through standards sync.
- A repository in `actionsOnlyRepositories` gets a new major version of
  `actions/checkout` only by an edit by hand, and its updates stop when the
  sync stops for it. Private repositories are not on the list while the
  schedule leaves them out.
- Dependabot options can change after a passing audit. The standard tracks the
  reviewed option set and values, not all future service behavior.
- Grouping and the pull-request cap bound bot-pull-request volume but not the
  cost of any single update's CI run. Workflow-level volume controls remain
  separate.
- A pull request can change the analyzer, policy, and tests together. Required
  review, branch governance, and pinned CI dependencies are repository controls
  outside the analyzer itself.

## Review triggers

Re-run this threat model when the analyzer accepts a new policy value, exception
reason, or waivable rule; when GitHub changes the `dependabot.yml` option set,
cooldown, or security-update semantics; when the schema version changes; or
after an incident where a dependency-update burst or an unsoaked release reached
CI.

## External authorities

- [OWASP Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html)
- [Dependabot options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)
- [Dependabot default package cooldown](https://github.blog/changelog/2026-07-14-dependabot-version-updates-introduce-default-package-cooldown/)
- [RFC 8259, The JavaScript Object Notation (JSON) Data Interchange Format](https://www.rfc-editor.org/rfc/rfc8259)
