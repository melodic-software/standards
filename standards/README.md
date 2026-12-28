---
standards-contract: 2.0.0
---

# standards

Prose standards that tooling cannot enforce: the reasoning-only tier of this catalog. Where `components/` owns executable policy and its contract tests, `standards/` holds judgments a human or agent makes: engineering conventions, code-review criteria, and operational process standards. The split between the two is itself a convention. See [engineering/enforceability-tiers.md](engineering/enforceability-tiers.md).

Three concerns live here:

- **[engineering/](engineering/)**: the standards a contributor follows while writing; [engineering/README.md](engineering/README.md) lists them.
- **[review/](review/)**: the criteria a reviewer applies to a change, plus thin per-stack overlays; [review/README.md](review/README.md) lists them.
- **[process/](process/)**: the operational standards for how work is tracked and moved; [process/README.md](process/README.md) lists them.

## How this is consumed

Prose is read, not executed. A reviewer or an authoring agent reads these files; no tool walks the directory tree to find them, apart from the standards index below. That makes the distribution model deliberately simple and decoupled:

- **Adopt by copy or by pointer.** `engineering/` and `process/` are copy-or-pointer only: a consuming repo either copies the files it adopts into its own tree, or points its contributor and review guides at this directory, and either way there is **no runtime coupling** to this repo: nothing there is fetched or imported at build time. The one read at review or authoring time is the org layer below. A copy carries the back-link and drift-check requirement in [`../distribution/governance-process.md`](../distribution/governance-process.md).
- **The indexed files are read from `main`.** The files the [standards index](#standards-index) lists are the org layer of the standards contract that planning, review and filing skills read; a repository keeps only its own additions in its `docs/standards/`. Those files use absolute URLs for every link, since a consumer reads them outside this tree.
- **`review/` additionally supports native reference.** A consuming repo's `REVIEW.md` can cite a heading in this tree, and a local review agent follows that citation into a pinned `standards` checkout mounted via `--add-dir`, depth that genuinely is fetched at review time. The CI review does not follow citations. While `standards` is public that mount is an anonymous checkout open to any consumer, public or private; what stays forbidden is mounting *private* content into a repo whose review output is more widely readable than that content ([`../distribution/REVIEW-CREDENTIAL.md`](../distribution/REVIEW-CREDENTIAL.md)). `REVIEW.md` itself (`../REVIEW.md`) states the mechanism and its severity crosswalk in full; this is a pointer, not a restatement of it.
- **Curate on adoption.** These are agent-agnostic standards. A consumer wires them into whatever harness it uses (a contributor guide, a review checklist, an agent's instructions) without this catalog dictating that harness. Adopt the files that fit; the standards do not assume a particular toolchain, repository layout, or agent.
- **Single owner, no double-statement.** Where a component config or hook lane already enforces a convention, prose references that enforcement rather than restating the rule, keeping executable policy the one source of truth.

## Standards index

This file is the team-layer index of the standards contract in
`melodic-software/claude-code-plugins` (`lib/references/standards.md`), found through
[`../docs/conventions/standards.yaml`](../docs/conventions/standards.yaml). A repository whose
`automation.json` sets `conventions.standardsRepository: "melodic-software/standards"` (or legacy
`docs/conventions/source-control.yaml` `standards_repository: melodic-software/standards` during
migration) reads it from `main` as its org layer, beneath its own `docs/standards/`. Each `File`
resolves relative to this directory.

| Surface | Applies when | File |
|---|---|---|
| agent-prompt-overrides | loading the opt-in organization profile overrides for `melodic-software` or `kyle-sexton` agent sessions | process/agent-prompt-overrides.md |
| agent-safety | force-pushing, pushing to a default branch, commenting on a pull request or issue, pushing or posting anything, meeting a denied command, or wanting to skip a hook | process/agent-safety.md |
| architecture-and-design | choosing dependency direction, feature slices, composition or inheritance, how expected failures are returned, transaction boundaries, or what is configurable | engineering/architecture-and-design.md |
| architecture-decision-records | writing, changing, deleting or citing an architecture decision record, or choosing its repository, file name or number | engineering/architecture-decision-records.md |
| automation-glossary | naming or documenting an automation concept that several repositories share, such as a lane, harness, provider, effect, or checkpoint | process/automation-glossary.md |
| autonomy-boundaries | classifying automation work across Tier 1 autonomous-safe, Tier 2 agent-reviewed, or Tier 3 human-intent mandatory gates | process/autonomy-boundaries.md |
| azure-naming | creating, naming or tagging an Azure resource; declaring Azure resources in code | engineering/azure-naming.md |
| bulk-mutation | a command or sweep that creates, deletes, or changes many objects; background or unattended runs; work spanning several targets | engineering/bulk-mutation.md |
| check-placement | adding or moving a formatter, linter, type check, test, scanner or guard; choosing between a session hook, a git hook and CI; making a check block | engineering/check-placement.md |
| cloud-orchestration | orchestrating local and cloud runs through `gh preflight` and `cloud-delegate` (headroom probing, dispatch, event-driven waits, and artifact synthesis) | process/cloud-orchestration.md |
| code-organization | writing code that another product, tool or pipeline could use, moving a helper to a shared place, copying a file from another repository, or changing what a module exposes | engineering/code-organization.md |
| concise-prose | writing or reviewing any prose: docs, comments, commit messages, PR bodies, replies | engineering/concise-prose.md |
| configuration-switch-naming | naming or reading an environment variable, CI, organization or repository variable, or settings key that turns a behavior on or off | engineering/configuration-switch-naming.md |
| container-supply-chain | writing or changing a Dockerfile or its build context; building, scanning or publishing a container image | engineering/container-supply-chain.md |
| design-for-change | designing or reviewing a module boundary, an extension point, configuration, dependency wiring, or a design pattern; any change whose reversal would edit many files | engineering/design-for-change.md |
| deterministic-artifact-scaffolding | creating or changing a template, schema or serializer for a repeated artifact such as a pull request, issue or decision record | engineering/deterministic-artifact-scaffolding.md |
| deterministic-work-execution | counts, diffs, sorting, arithmetic, inventories; composing shell commands an agent runs | engineering/deterministic-work-execution.md |
| documentation-and-citations | citing upstream docs or using a fact from them; labeling the basis of a recommendation | engineering/documentation-and-citations.md |
| documentation-existence | adding, keeping or deleting a Markdown file; deciding where content belongs that is not code | engineering/documentation-existence.md |
| domain-driven-design | modeling a domain with entities, value objects, aggregates, domain events or repositories; naming types and operations in the language of the domain | engineering/domain-driven-design.md |
| enforceability-tiers | writing or reviewing a convention; deciding whether a tool, a tool plus a person, or judgment alone can enforce it | engineering/enforceability-tiers.md |
| engineering-philosophy | any non-trivial design decision; choosing defaults for failures, timeouts, retries, idempotency or platform support | engineering/engineering-philosophy.md |
| filing-prs-and-issues | opening a pull request or filing an issue: the title rule, body sections, linkage line, issue fields per type, and the routing labels | process/filing-prs-and-issues.md |
| github-actions-workflows | authoring or updating GitHub Actions workflows: `actions.lock`, `uses: $/...`, `parallel:` steps, and `upload-artifact@v7` `archive: false` | engineering/github-actions-workflows.md |
| glossaries | creating, moving, changing or pruning a `GLOSSARY.md` or `GLOSSARY-MAP.md`; settling what a word means or which of two names to use | engineering/glossaries.md |
| identifiers-and-metadata | giving a thing an ID, title or folder; deciding where status, owner, version, category or other metadata is kept | engineering/identifiers-and-metadata.md |
| issue-tracker | filing, titling, triaging or closing an issue; choosing native Issue Statuses, `Work status`, fields, Issue Artifacts, `"Relates to"` links, or milestones | process/issue-tracker.md |
| legacy-and-migration-debt | renaming, replacing or removing code, APIs or docs; adding or reviewing a shim, fallback or deprecation | engineering/legacy-and-migration-debt.md |
| naming | naming or renaming a file, folder, type, function, variable, configuration key or branch | engineering/naming.md |
| progressive-disclosure | writing or splitting an instruction file, index, rule or long page; deciding what loads every session and what is read on demand | engineering/progressive-disclosure.md |
| reference-dont-duplicate | a fact, value, or rule appearing in more than one place; origin or history notes in code or docs | engineering/reference-dont-duplicate.md |
| review-policy-defaults | evaluating PR risk, architecture, decisions, or break-glass axes, policy cascade files, Dependabot/security-patch fast-track, or draft pull requests | review/policy-defaults.md |
| runtime-matrix | targeting language versions, automation runtimes, and consumed native static-analysis binaries across repositories | engineering/runtime-matrix.md |
| secrets-lifecycle | creating, storing, rotating or revoking an API key, token or other machine secret; responding to an exposed secret | engineering/secrets-lifecycle.md |
| session-time-agent-output-trust | acting on an agent's status, summary, diagnosis or completion claim; reporting results to whoever will act on them | engineering/session-time-agent-output-trust.md |
| shareable-artifact-design | building or changing a plugin, template, workflow, script or configuration component that others will adopt | engineering/shareable-artifact-design.md |
| simpler-code | writing or reviewing code; proposing a new check, process, document, or dependency; serializing work; keeping an existing mechanism | engineering/simpler-code.md |
| source-authority-tiers | grounding a recommendation, option, or decision; judging how much a source is worth | engineering/source-authority-tiers.md |
| upstream-contributions | checking an external project's contribution policy and filing human-authored reports when AI-generated contributions are banned | process/upstream-contributions.md |

Executable contracts graduated out of this prose index live in their owning tools:

- **Factory handoff contract (`<!-- factory-handoff:v1 -->`):** [`../components/factory-handoff-contract/schema.json`](../components/factory-handoff-contract/schema.json) (validator and trust-boundary notes in [`../components/factory-handoff-contract/README.md`](../components/factory-handoff-contract/README.md)).
- **Label taxonomy and naming grammar:** `melodic-software/github-iac` `Labels.cs` and `tests/MelodicSoftware.GithubIac.Tests/LabelsGrammarTests.cs`.

## Changing a normative file

A change to a rule another file cites or assumes needs the cross-doc
reconciliation step in
[`../distribution/governance-process.md`](../distribution/governance-process.md)
before it merges, not after.

## On testing this directory

Reasoning-only standards carry no behavioral fixtures; mechanical checks verify Markdown lint, spelling, EditorConfig, offline link integrity, and the [Standards index](#standards-index) file-existence, completeness and absolute-URL rules ([`harness/contracts/check-repo-contracts.mjs`](../harness/contracts/check-repo-contracts.mjs)).
