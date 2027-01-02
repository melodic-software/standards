# Issue-tracker playbook

House style for GitHub issue titles, native mechanisms vs labels, the order, state and awaited person of an issue, and PR linkage across Melodic Software repositories. Read before filing issues or changing issue fields.

## Issue titles

Issue titles are plain, verb-first free text ("Retry the token mint on a 502") with no `X:`, `[X]`, or Conventional Commits prefix. Categorization lives in structured metadata (native Issue Types `Bug`/`Feature`/`Task`, labels, parent issues); PR titles stay Conventional Commits because squash-merge makes them default-branch subjects.

- **Issue templates:** A template sets no title; the filer writes it. It sets the Issue Type through `type:`.
- **Open vs closed:** Retitle non-conforming open issues unless automation matches by exact title; leave closed issues untouched.
- **Per-repository overrides:** Personal repos (no native Issue Types) keep plain titles and express type via labels. Any deliberate divergence must be recorded in the repo's `AGENTS.md` (pattern, scope, rationale, link to this section).

## Filing an issue

Every issue (human, agent, or bot) carries:

- a plain title;
- native Issue Type (set at filing via `--type` or a template);
- priority, if it is known (never a placeholder);
- verifiable acceptance criteria before work starts, each result with its proof ([sections per type](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#issues));
- a parent issue when decomposing larger work, and a blocked-by edge when waiting on another issue.

Bot status reports belong in workflow job summaries; file issues only for incidents needing action (one per incident).

## The type axis

Org repos use native GitHub Issue Types (`Bug`, `Feature`, `Task`), never parallel type labels. Always pass `--type` at creation; no scheduled job backfills types. Find untyped issues by `type == null` in API output, not by a search. Personal repos retain a labeled type axis defined in their account's `github-iac` program.

## Which mechanism does which job

| Job | Mechanism |
|---|---|
| Kind of work | Issue Type |
| Universal work lifecycle | native GitHub Issue Status (and web-UI Repository Boards) |
| Order of a build | label `run:implement` ([Order a build](#order-a-build)) |
| Single-value triage metadata (Priority, Size, Complexity, Uncertainty) | organization issue field |
| PR state, PR holds (`needs-human`), session-builder handoffs (`needs-session`), ownership (`session-owned`), stackable flags | label |
| Work breakdown | sub-issues under a parent issue |
| Blocking wait on other work | blocked-by relationship |
| Each field of a pull request | [who sets it](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-fields) |
| Blocking decision or step of a person | pinned comment "Action required" and the person as assignee |
| Non-blocking peer link | native symmetric `"Relates to"` link |
| Versioned plan or rich specification attachment | native Issue Artifact (`gh issue artifact`) |
| Evidence: images, videos, reports and long logs | [the place in the filing guide](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#evidence) |
| Won't-fix / duplicate closure | close state reason + native Issue Status |
| Recurring queue or board view | saved view |

An Issue Type or a single-select issue field holds one value per issue. Labels cannot stop an issue carrying two values from the same axis, so kind of work, Priority, Size, Complexity and Uncertainty are never label axes in organization repositories. Project fields are not used for these properties, because an issue outside the project has no value.

Prefer native mechanisms supported across most GitHub entities. Group related issues under a parent issue.

### Issue fields

Canonical Issue Types (`Task`, `Bug`, `Feature`) and organization single-select Issue Fields (`Size`, `Priority`, `Complexity`, `Uncertainty`), their option names, ranks and descriptions are defined in [`components/issue-fields/fields.json`](https://github.com/melodic-software/standards/blob/main/components/issue-fields/fields.json) (SSOT). `Size: large` explicitly means the issue is too broad for a single autonomous slice and must be split into smaller native sub-issues before it is ordered.

Fields are provisioned once in organization settings. Private organization numeric field and option IDs are recorded exclusively in `melodic-software/github-iac` (`.github/governance-verify/expected-org-security.json`), never in this public repository. Option names are lowercase kebab-case. Option names and option IDs are both contracts: some lanes match option IDs (deleting and recreating an option breaks them until recorded IDs are updated), while other readers and GitHub's REST write API use option names, so update every reader and writer before renaming an option.

## Order, state and awaited person

Each fact has one means, and no field or second label repeats it, because two copies of one state drift apart:

| Fact | Means |
|---|---|
| A build is ordered | the label `run:implement`, which the build uses up |
| How far the work is | GitHub's issue status |
| Who is awaited | the assigned person |
| What that person does, and why | the pinned comment ["Action required"](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#action-required) |

### Order a build

- **Order:** The label `run:implement` orders one build of the issue. The build removes the label when it has a result or needs a person. Another build needs a new order.
- **Who orders:** A [trusted person](https://github.com/melodic-software/standards/blob/main/components/trusted-actors/README.md), or triage for a bug against agreed behavior. An agent session of a trusted person may also order such a bug; for a feature or a task it needs the owner's yes first.
- **What is built:** An issue with verifiable acceptance criteria, no open sub-issue and no open blocked-by edge, as soon as a build slot is free. An issue of `Size: large` is split, not built.
- **Proof:** The event of the label names who set it. GitHub keeps no record of who changed an issue status (verified on [`pr-pipeline-sandbox#456`](https://github.com/melodic-software/pr-pipeline-sandbox/issues/456#issuecomment-7226850153), 2026-11-27), so a status never proves an order.
- **Templates:** No issue template or form sets the label, because filing an issue does not order its build.

### State of an issue

Enrolled repos use native Issue Statuses. GitHub's pages own how they behave:

- **Statuses, and the moves that a linked pull request makes:** [About issue statuses](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses).
- **Reading and writing:** [list the statuses of a repository](https://docs.github.com/en/rest/repos/planning-statuses), [update an issue](https://docs.github.com/en/rest/issues/issues#update-an-issue) and [search by status](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests#search-by-issue-status).
- **Workflows:** [run on a status change](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/issue-status-webhooks-and-workflows#running-a-workflow-when-a-status-changes). Treat a `null` status as unset.
- **Repository Boards:** a person sets them up in the web UI as Saved Views.

### Ask a person

- **Assignee:** An assigned person has a question to answer or a step that only they can do. Nothing else assigns a person: no report, no claim.
- **Decision:** A decision is a question on the issue that needs it, never an issue of its own. It stands in the pinned comment ["Action required"](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#action-required), with the reason.
- **End of the assignment:** The person answers with the label `run:implement`, and the start of the build removes an assignment that our own automation made. Otherwise the person removes it, once the answer is in the issue.
- **Pull requests:** A label holds them: [routing labels](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#routing-labels).

### Dependencies, claims, and peer links

- **Blocking:** Native blocked-by edge (auto-clears on blocker close), never a label.
- **Peer links:** Native symmetric `"Relates to"` edge (`addRelatesTo` / `removeRelatesTo`, REST `/relates_to`), distinct from directional blocked-by and parent/sub-issue edges.
- **Claims:** Never an assignee and never a label. Before starting, look for a [linked branch](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-a-branch-for-an-issue) or an open pull request of the issue: either one means that somebody is building it.

### Issue Artifacts

Use native [Issue Artifacts](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/using-artifacts-with-issues) ([`gh issue artifact`](https://cli.github.com/manual/gh_issue_artifact)) as additive companion attachments alongside existing issue comments (e.g., `plan v1`) for versioned Markdown (`generic`) and HTML (`embedded_html`) specs. Read the metadata of the revisions with `view --json versions`, and the content of one with `download --version <n> --output -`.

### Triage

A new issue needs no mark to be triaged. Triage checks that it holds the sections required when filing and before work starts, and sets the Issue Type (when unset), `Priority` and `Size`. If something is missing or a person must decide, it [asks a person](#ask-a-person). Priority is set only when assigned, never as a placeholder.

### Recurring and rolling items

Never reconcile recurring items by title, because a [title search](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests#search-by-the-title-body-or-comments) also finds other issues. Identify them by a bare marker label (e.g., `recurring`) **plus** a hidden HTML-comment body marker carrying stable identity.

## Closing pull requests and PR lifecycle

Use GitHub's native [closing keywords](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue) for PRs that resolve issues; plain text does not auto-close. Allowed keywords, negated-closer rules, and PR/issue body sections are owned by `components/pr-convention-policy/policy.json` and `components/issue-body-contract/contract.json`, rendered in [filing-prs-and-issues.md](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md#pull-request-body) and checked advisory by `ci-workflows`' `check-contract` composite inside `CI Status`.

Automation capabilities follow a four-state PR lifecycle:

1. **`readonly`:** Emits analysis artifacts or issue comments only; pushes no branch and opens no pull request.
2. **`draft-pr`:** Opens a draft pull request on a verified diff; automated review lanes skip drafts until marked ready.
3. **`pr-held` (`pr` + `needs-human` hold):** A ready pull request that waits for the owner under the [owner stop contract](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md#owner-stop-contract). Set the label before marking the pull request ready, because it could merge first. The label pauses automatic unblocking, so whoever opened the pull request resolves the findings. Only the owner's answer ends the wait: the owner removes the label, or an agent removes it and records that answer in a comment. The review workflow may clear a hold that it set itself.
4. **`pr-autonomous` (`pr` autonomous flow):** A ready pull request advancing through checks, review, unblocking (`needs-session` when handed off to a local builder), and merge queue gated by the required checks.

## Optional conventions

- **🤖 suffix:** Marks bot-authored comments at a glance.
- **Cite evidence on close:** Link or quote logs, runs, or upstream releases when closing on external evidence.
- **Ignore stale 🔒 markers:** A linked branch or an open pull request is the only claim signal.

## Related

- `melodic-software/github-iac`: the set of labels. A new or changed label goes through it, and it tests the name.

## Named readers

- `melodic-software/ci-workflows` `.github/actions/report-failure-issue/action.yml`: applies the plain-title and hidden-body-marker convention for automated failure issues.
- `melodic-software/standards` `components/literal-ban-policy/policy.json`: cites this file as the source standard for `issue-form-run-implement` and `single-value-eval-run-label`.
- `melodic-software/standards` `components/ast-grep/rules/gh-tracker.yaml`: enforces the plain issue title and the labels of `github-iac`.
- `melodic-software/standards` `components/pr-convention-policy/contract-docs.mjs`, [`standards/README.md`](https://github.com/melodic-software/standards/blob/main/standards/README.md#standards-index), `standards/process/agent-prompt-overrides.md`, `standards/process/autonomy-boundaries.md`, `standards/process/filing-prs-and-issues.md`, `standards/review/policy-defaults.md`, `components/issue-body-contract/README.md`, `components/work-implement/README.md`, and `distribution/governance-process.md`.
- `melodic-software/github-iac` `README.md`: label and organization issue-field governance reference.
