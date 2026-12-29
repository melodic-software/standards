# Documentation existence

Whether a tracked page may exist at all is decided before any other documentation convention applies. Code owns the behavior it expresses; a hand-written page restating that behavior is a second source of truth. When the two disagree, a reader (human or agent) cannot tell which is canonical, and every read of the page costs attention and tokens whether or not it is still true. Such a page drifts by construction: no discipline keeps prose aligned with code it merely describes. This is a reasoning-only judgment. Whether code could express a given piece of content is a question of meaning, not format ([enforceability-tiers.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/enforceability-tiers.md)).

## The admission test

Could a reader with repository search derive this content from the code itself?

- **Yes**: the page may not exist. The code is the source of truth, and when it is hard to derive answers from, the fix is better organization, naming, and structure ([code-organization.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/code-organization.md), [naming.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md)), not a page explaining it.
- **No**: admit the content into one of [the files that remain](#the-files-that-remain), then hold it to the rest of the family: one copy per fact ([reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md)), deference to upstream owners ([documentation-and-citations.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/documentation-and-citations.md)), layering ([progressive-disclosure.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/progressive-disclosure.md)), and wording ([concise-prose.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/concise-prose.md)).

## What earns existence

Content whose source of truth is the page itself, what code cannot express:

- **Decision records** explain which alternatives were rejected and why when code cannot show it. A record must pass the [qualification rubric](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-decision-records.md#qualification) and receive Tier 3 owner approval ([autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)); use the [`/architecture:adr` skill](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/architecture/skills/adr/SKILL.md) to draft or review one.
- **Glossary**: what the words behind the names in the code mean; [glossaries.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/glossaries.md) owns this surface.
- **Navigation**: one thin index whose entries are pointers with just enough context to route a reader to the scenario-scoped file they need, never summaries of what those files say. [progressive-disclosure.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/progressive-disclosure.md) owns the layering shape; link validity is the deterministic edge a tool can own.
- **Policy and wiring**: the decisions, empirical findings, and operator recipes [documentation-and-citations.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/documentation-and-citations.md) names as what the repo records instead of upstream bodies.

## The files that remain

A repository keeps these hand-written Markdown files and no others:

- decision records and glossaries;
- one `README.md`, at the root;
- files a tool loads by their name or path, such as `AGENTS.md`, `CLAUDE.md`, `REVIEW.md` and issue templates;
- files a check or another rule of the repository requires by name, such as the [`README.md`](https://github.com/melodic-software/standards/blob/main/harness/contracts/check-repo-contracts.mjs) and the [`THREAT-MODEL.md`](https://github.com/melodic-software/standards/blob/main/docs/component-lifecycle.md#threat-model) of a component in `standards`;
- license texts;
- Markdown the repository exists to deliver, such as a standard, a skill or a prompt.

Navigation, policy and wiring go into these files, never into a page of their own. A runbook is a section of one of them or, better, a command. What a folder's `README.md` would say goes into the help of its command, its schema, a test, a decision record or its glossary, or nowhere when the code already says it. Plans, research, reviews and notes are working material and stay uncommitted.

## What is refused

Hand-written restatement of anything the code expresses: how-it-works narration, API and behavior descriptions, module-by-module walkthroughs, architecture recaps of what the structure already shows. Two exceptions are sanctioned elsewhere and stand:

- The **Expose** role in [reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md): onboarding restatement with a pointer back to the source.
- **Automated derivation**: a page generated from code (an API reference from doc comments, schema docs from types) is a derived artifact, not a second source, admitted only while its regeneration is automated. A hand-maintained copy of generated output is refused. A hand-maintained copy with only a recorded recheck trigger or as-of date is not automated derivation and is refused.

## Failed admission is deleted, not updated

Drift inside an admitted page is a defect: fix the page. A page that fails the admission test is drift by construction, and updating it only re-arms the trap: the remediation is deletion, after relocating anything admissible to its owning category. This is the specific-case override of the general stale-descriptor rule ([code-quality.md](https://github.com/melodic-software/standards/blob/main/standards/review/code-quality.md)): a behavior change that invalidates an admitted page's descriptors is completed by updating them; one that invalidates a page which fails admission is completed by deleting it. Apply the test opportunistically: when work touches a page, judge its existence before its accuracy.

## Sources

- Michael Nygard, ["Documenting Architecture Decisions"](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions) (2011): decision records exist to capture context, alternatives, and consequences that the resulting code cannot show.
- Matt Pocock, [on ADRs for agents](https://x.com/mattpocockuk/status/2060454199838544079) (X, 2026): "the thinnest layer of docs that captures the stuff code can't"; well-organized code, not a layer of docs describing it, is what an agent should read.
