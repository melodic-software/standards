# Documentation and external citations

A source of truth that lives outside the repo is owned by that upstream, not by you: a vendor's product docs, a framework reference, a cloud dashboard, an API reference, a registry page. Copying its content into tracked files creates a snapshot that decays the moment the upstream changes. Cite it; fetch it at read time. This complements the in-repo discipline (see `reference-dont-duplicate.md`): one governs facts you own, this governs facts someone else owns. These are reasoning-only judgments. A link checker can verify that a cited URL still resolves, but whether to cite rather than copy, and where the citation lives, is yours to decide.

## Upstream bodies are read-on-demand

Catalogs, defaults, limits, versions, schemas, flag inventories, pricing, benchmark scores, lifecycle mechanics, and install matrices are upstream-owned. Do not store them in tracked files, whether prose, code or data. Link to the section that owns the fact, or read it at run time. What the repo records instead is **policy and wiring**: the paths it commits, the decisions it made, the empirical findings it observed, and operator recipes that have no stable upstream source.

For one fact, cite either your own policy hub or the upstream URL, not both with recap prose between them. The hub owns repo policy; the upstream owns product behavior.

The only upstream facts you may store:

- A version or hash that a tool updates.
- A value a program needs and cannot look up, kept once, in data, beside its link.
- What you measured yourself, in the record of that measurement.
- A minimal install or verify command for which no stable upstream source exists for your exact wiring. Point at the upstream for everything around it.
- Source text that the repository owner decided to keep word for word because agents need the wording. The root `README.md` or a decision record states that decision; do not shorten or summarize the text.

A date or a recheck trigger does not make any other copy acceptable.

## Place the citation where it is read

Documentation is rarely read top to bottom. Place an upstream link at the sentence that actually defers to it, so it survives a partial read or a search hit, not only in a footer. Pages that are read whole (reference hubs, overviews) additionally aggregate their external links in a footer section so a whole-file reader sees every authority at once. Both placements together beat footer-only, because readers attend to the start and end of a document more than its middle ([Liu et al., "Lost in the Middle", TACL 2024](https://aclanthology.org/2024.tacl-1.9/)).

## Two distinct footer kinds

Keep research provenance separate from product documentation:

- A **sources** footer holds research provenance, the durable reasoning behind a convention: books, talks, studies, papers.
- An **external-authority** footer holds vendor, framework, and cloud *product* documentation URLs: the living references a reader fetches for current behavior.

## Label the basis of a recommendation

Durable decision records, design proposals, security or trust-boundary recommendations, and disputed or non-obvious defaults or limits carry a `Basis:` label that names where the claim came from: a `file:line`, a tool's output, a URL retrieved in the current session, or `judgment` when no source stands behind it. The label lets a reader check load-bearing claims without re-deriving them and shows which ones rest on the author alone.

Routine conversational replies and obvious or uncontested inline values need not carry per-item `Basis:` tags; existing tracked prose need not be relabeled, and a convention document rests on its sources footer. An architecture decision record carries no `Basis:` label; [architecture-decision-records.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-decision-records.md) owns its content.

`judgment` alone is not enough for a decision that bears on security, a secret or a trust boundary, or that cannot be undone. When research cannot settle such a decision, present it as an open question that names the evidence that would settle it, not as a recommendation. Who decides any other judgment-only call is set by the consuming repository's or operator's own instructions.
