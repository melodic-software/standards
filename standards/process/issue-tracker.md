# Issue-tracker playbook

How the organization uses its issue tracker: the free-text convention for issue titles, which axes are expressed as labels versus native GitHub mechanisms, and the closing-keyword and comment conventions that connect issues to the pull requests that resolve them; label naming and governance live in [label-taxonomy.md](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md). This is a reasoning-only convention: it owns *usage and process*, the judgments a person or agent makes while triaging. It does not own the label definitions or the repository topology; those are deployed as infrastructure-as-code, and this playbook points at them rather than restating them. It is the house style for every issue, whoever files it: read it before filing an issue or changing an issue field or milestone.

## Issue titles

The [label naming grammar](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md#naming-grammar) governs labels only. Issue titles are free text: there is no enforced prefix vocabulary, and titles do not carry a conventional-commit-style tag such as `[CC]` or `feat(scope):`. This is a deliberate choice, not a gap: GitHub's categorization mechanism is structured metadata (org Issue Types, labels, milestones), not title encoding. The type axis lives in native Issue Types (`Bug`, `Feature`, `Task`); the area axis lives in labels or the parent issue. A title prefix would duplicate an axis that already exists elsewhere and drift out of sync with it. Write a plain summary that describes the issue, starting with a verb where the issue is work to do ("Retry the token mint on a 502"), with no `X:` or `[X]` prefix.

**Structured metadata, not title prefixes.** Set the type with `--type` or the issue form's Types field; set area and other axes with labels. PR titles are unchanged, remaining Conventional Commits enforced by the `check-contract` composite inside the required `CI Status` check, because squash-merge makes the PR title the default-branch subject line. Issue titles and PR titles serve different layers and follow different rules.

**Issue forms set no title prefix.** GitHub's issue-form examples ship a `title: "[Bug]: "` default; forms here leave `title` empty and set the type through the form's `type:` key instead, so every issue reads the same. The one exception is the agent-ready work-item form, which sets no type: its work can be a bug, a feature or a task, so triage sets the type (the [issue-body contract](https://github.com/melodic-software/standards/blob/main/components/issue-body-contract/README.md#rules-the-contract-keeps) records why).

**Open issues conform; closed ones stay.** Retitle an open issue that breaks this rule, unless automation finds that issue by its exact title. Closed issues are not backfilled.

**Per-repository overrides.** Every organization and personal-account repository follows this rule by default; personal repositories have no native Issue Types, so they keep plain titles and express the type axis through labels (see "The type axis" below). A repository that needs a deliberate divergence records it in its own `AGENTS.md`—naming the title pattern, scope, and why structured metadata does not cover it—and links back to this section. Drift is caught at triage and review rather than by a hard CI gate on free-text issue titles.

## Filing an issue

Every issue meets one rule, whether a person, an agent session or a bot workflow files it:

- a plain title, as above;
- the Issue Type set;
- native Issue Status (on enrolled repositories), `Work status`, Size, Complexity, Uncertainty and a priority;
- a parent issue when the work belongs to a larger one;
- a blocked-by edge when it waits on other work or a decision (see "The status axis" below).

The title and Issue Type are set at filing, always, except on an issue filed through the agent-ready work-item form, whose type triage sets. The filer sets the other values it knows at filing; triage sets the rest before the issue is worked, and no value is ever a placeholder. A bot that files the same kind of record repeatedly (a post-merge alert, a monitoring incident) knows these values and sets them at filing. An issue tracks work with an owner, so a bot's current status belongs in its run's job summary; it files an issue only for an incident that needs action, one per incident.

## The type axis

On organization repositories the type axis is **native GitHub Issue Types**, not labels. Issue Types are an organization-level, single-select field: an issue carries **at most one** type, never two. GitHub positions them as the successor to a type-prefixed label. They are the governance mechanism for this axis; there is no parallel type label alongside them. GitHub does not require every issue to carry a type: search exposes a positive `type:"Bug"`-style qualifier per enabled type but no `no:type` negation to find the untyped remainder directly (querying `no:type` silently returns the unfiltered total, not a filtered one), so finding what's missing means comparing per-type counts against the total or reading an issue's `type` field, which is `null` when unset. An issue created via a form or API call that skips the field can silently fall outside the taxonomy this way.

**Issue creation always sets the type**, apart from the agent-ready work-item form above. CLI and agent-driven issue creation passes `--type` with one of the org's enabled native types, for example `gh issue create --type Task` (or `Bug`/`Feature`, whichever applies). The web UI's issue form surfaces the same Types field at creation time, but GitHub does not force it to be filled in there either; setting it is this policy's requirement, not something the platform enforces on either path. No scheduled job assigns a type ([ADR 0003](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0003-issue-type-axis-native-issue-types.md) records why). An issue that skips the field stays untyped until a person or the triage lane sets one of the live organization types.

Personal accounts have no native Issue Types, so their repositories retain a labeled type axis under the same naming grammar. This is a deliberate per-account divergence, not drift; each account's own infrastructure-as-code program is the record of which mechanism its repositories use (see [Definitions live in infrastructure-as-code](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md#definitions-live-in-infrastructure-as-code)).

## Which mechanism does which job

| Job | Mechanism |
|---|---|
| Kind of work | Issue Type |
| Universal work lifecycle (`Backlog` -> `Todo` -> `In progress` -> `In review` -> `Done` / `Not planned` / `Duplicate`) | native GitHub Issue Status (and web-UI Repository Boards) |
| Trusted lane admission and holds (requiring persisted setter identity), plus single-value triage metadata (`Work status`, Priority, Size, Complexity, Uncertainty) | organization issue field |
| Pull-request state, holds included; flags that stack | label |
| Breaking work down | sub-issues under a parent issue |
| Waiting on other work or a decision | blocked-by relationship |
| Non-blocking peer relationship between related issues | native symmetric `"Relates to"` link |
| Versioned plan or rich specification attachment (additive companion to comments) | native Issue Artifact (`gh issue artifact`) |
| A goal with a due date | milestone |
| Closed as not planned or as a duplicate | the close state reason (and corresponding native Issue Status) |
| A recurring queue or filter (including board view) | saved view |

Choose a mechanism by what the value means, its scope, the data and metrics it must yield, and whether it must trigger automation. Prefer the one most GitHub entities support, and add as few customizations as possible. The same concept may be a field on issues and a label on pull requests, since pull requests carry no issue fields. A won't-fix bug is the `Bug` type closed as not planned, not a label. Use a milestone only for a goal with a due date; otherwise group work under a parent issue.

### Issue fields

Issue fields are defined once for the organization by an organization owner in its settings; no infrastructure-as-code resource manages them yet, so `github-iac`'s [ADR 0016](https://github.com/melodic-software/github-iac/blob/main/docs/adr/0016-issue-fields-size-complexity-uncertainty.md) and its drift record hold each field's and option's id. Option names are lowercase kebab-case, like labels. Automation writes an option by its id, so an option can be renamed without breaking a writer; a deleted and recreated option gets a new id.

## The status axis

Prefer a native mechanism over a status label wherever GitHub offers one, because the native mechanism carries behavior the label can only imitate. Issue status splits into **two orthogonal axes** because universal work progress and trusted automation admission have different audit requirements:

### Axis 1: Universal work lifecycle (native GitHub Issue Status)

Enrolled repositories use GitHub's native Issue Statuses (`GET /repos/{owner}/{repo}/planning-statuses`) for universal work progression:

- **Fixed progression:** `Backlog` -> `Todo` -> `In progress` -> `In review` -> `Done` / `Not planned` / `Duplicate`.
- **Automatic pull-request synchronization:** Opening a draft pull request with a closing keyword (`Closes #n`) moves `Todo` -> `In progress`; marking the pull request ready moves `In progress` -> `In review`; closing it unmerged reverts `In review` -> `In progress`.
- **Repository Boards:** Native statuses power repository-scoped boards via web-UI Saved Views (`View options` -> Board). No public REST or GraphQL API manages board layouts in preview (checked 2026-11-27), so configure boards in the web UI rather than infrastructure-as-code.
- **API and query contract:** Write native status via REST `PATCH /repos/{owner}/{repo}/issues/{number}` with string `status: "<Name>"` (passing an integer returns HTTP 422) or GraphQL `setIssueStatus`. Filter via search qualifier `status:...`. Open issues created before repository enrollment carry `status: null` until touched; readers must treat `null` or absent status as unset rather than failing.
- **Workflow trigger watch-out:** Unfiltered `on: issues` workflows fire on `status_changed` (including automatic PR transitions). Workflows scoped to explicit `types:` (such as `[field_added]`) are unaffected.

### Axis 2: Trusted lane admission and holds (`Work status`)

Keep the organization issue field `Work status` strictly separate from native Issue Status:

- **Why the split is required:** Live verification ([`pr-pipeline-sandbox#456`](https://github.com/melodic-software/pr-pipeline-sandbox/issues/456#issuecomment-7226850153), checked 2026-11-27) confirmed that native Issue Status transitions (both manual `PATCH`/`setIssueStatus` writes and automatic PR transitions) emit **zero** persisted actor or timeline events in REST `/timeline`, REST `/events`, or GraphQL `timelineItems`; only transient `issues: status_changed` webhooks fire. Unattended lanes verify who granted `agent-ready` or set a hold through persisted `fieldEvents` setter identity, so native Issue Status cannot replace `Work status` for trusted admission or holds.
- **`Work status` holds the single trusted lane state.** Its field and option IDs are recorded in `github-iac` (see "Issue fields" above); the name keeps it apart from native Issue Status and project Status fields.
- **A hold is a `Work status` value.** A hold means *a human must act before work can continue*, such as waiting on the owner's decision (`needs-owner-decision`) or on the reporter's information (`needs-reporter-info`). An issue holds one, as its `Work status`; no label mirrors a status or a hold, so a label and the field never disagree. Pull requests carry no issue fields, so `needs-human` stays a label there.
- **Work that waits on a decision is blocked by a decision issue.** File the decision as its own issue, `Work status` `needs-owner-decision`, assigned to the owner, and add a blocked-by edge from the waiting issue to it. When the owner decides and the decision issue closes, the edge clears and the waiting work becomes startable. A dependency written only in prose stops nothing.

### Dependencies, claims, and peer links

- **Blocking is a dependency edge, not a label.** Model "this cannot proceed until that is done" as a native blocked-by relationship between issues. The edge resolves itself when the blocker closes; a label has to be cleared by hand and silently goes stale.
- **Peer relationships use native symmetric `"Relates to"` links.** Model non-blocking cross-references between related issues with native `"Relates to"` edges (GraphQL `addRelatesTo` / `removeRelatesTo`, REST `GET /repos/{owner}/{repo}/issues/{number}/relates_to`, emitting `relates_to_added` on `/timeline`), distinct from directional `blocked-by` edges (which gate startability) and parent/sub-issue edges (which decompose work).
- **Claiming is an assignee plus a lease, not a label.** A worker taking an issue sets themselves as its assignee under a time-boxed lease, so ownership and its freshness live in the native field where a second worker can trust them, rather than in a label anyone can leave behind. The work-items plugin's [tracker-seam lease protocol](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/work-items/tools/work-item-tracker/CONTRACT.md#lease-protocol) defines the lease semantics (expiration, renewal, concurrent-claim arbitration).

### Issue Artifacts

Use native GitHub Issue Artifacts (`gh issue artifact {create,edit,list,view,download,delete}`, backed by REST `/repos/{owner}/{repo}/issues/{number}/artifacts`) for versioned Markdown (`generic`) and HTML (`embedded_html`) plans or rich specifications that benefit from non-destructive revision history (`--restore-version` appends a new version with `actor.login`):

- **Additive companion posture:** Publish Issue Artifacts as additive companion copies alongside existing issue comments so automated readers expecting `planning:plan v1` comments continue working without breaking.
- **CLI quirk (`gh 2.105.0`):** `gh issue artifact view` rejects combining `--version` with `--json`; use `--json versions` to inspect revision metadata or `download --version <n> --output -` to read a specific revision body.

### Triage floor: an unset `Work status`

Every new issue passes through triage. An issue whose `Work status` is unset, or `needs-triage`, is not yet classified: that is the floor, and no label marks it. Every path that files an issue (a form, the API, a bot) reaches it without a write, so nothing applies a floor. A priority is set only when it is assigned, never as a placeholder.

The creating bot or scheduler for infrastructure issues (lane telemetry, rolling reports, scheduled maintenance) sets its own `Work status` at creation when the issue skips triage.

Exit is the triage step: whoever triages, a person or the triage lane, sets the real `Work status`, priority and area. This playbook records the posture only.

### Recurring and rolling items

GitHub's `in:title` search is containment-only, with no exact-title-equality qualifier, so reconciling recurring or rolling work items by title match is fragile: any edit, punctuation drift, or superset match breaks client-side exact-match logic.

Reconcile recurring items by a dedicated bare marker label (for example `recurring`), another deliberate exception to the colon-space grammar (see [Naming grammar](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md#naming-grammar)), **plus** a hidden HTML-comment body marker that carries the stable identity. The title is display-only. The work-items plugin consumes this convention; its implementation lives in `claude-code-plugins`, but the org-wide rule is recorded here.

## Closing pull requests

A pull request that resolves an issue uses one of GitHub's native closing keywords as the default house style. The keyword is what wires the automatic link and auto-close on merge; a plain-text reference like "see #123" does neither, and a disclaimer around a keyword does not stop it, because GitHub's parser ignores the surrounding words. The pull-request body contract is not restated here: the `body` fields of `components/pr-convention-policy/policy.json` record it (the accepted linkage lines, including how to link without closing and the no-issue opt-out, and the required sections), and the generated [filing guide](https://github.com/melodic-software/standards/blob/main/standards/process/filing-prs-and-issues.md) states it, with the issue fields per type, for whoever writes the pull request or issue. The practice applies org- and account-wide, not only where a CI gate can check it. The shared `ci-workflows` `check-contract` composite inside each requires-ci repository's `CI Status` check reports it, leaving an advisory comment and the `needs-issue-linkage` label rather than failing the check, and repositories without CI follow the same convention unreported.

## Optional conventions

The following are documented patterns, not requirements. Use them where they add signal, skip them where they don't:

- **🤖 marks a bot-authored comment.** A trailing 🤖 on a comment tells a human reader at a glance that an agent, not a person, wrote it.
- **Cite the evidence when closing on it.** A pull request or comment that closes an issue because of external evidence (a log, a run, an upstream release) links or quotes that evidence rather than asserting the conclusion bare.
- **A 🔒 marker is stale.** The assignee and its lease are the claim signal; ignore any 🔒 left on an issue.

## Related

- [`label-taxonomy.md`](https://github.com/melodic-software/standards/blob/main/standards/process/label-taxonomy.md): where the label set is defined, the label naming grammar, and how labels change.
