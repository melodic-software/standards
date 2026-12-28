# Code organization and module boundaries

How code is grouped, shared, and exposed determines how cheaply it can change. The aim is units that own one concern, expose a deliberate contract surface, and keep everything else private, so a change behind the surface never breaks a consumer. These are reasoning-only structural judgments.

## Share from the first use; never copy

Write once, reuse everywhere, where "everywhere" is the whole organization ([ADR 0013](https://github.com/melodic-software/standards/blob/main/docs/adr/0013-build-reusable-code-in-its-shared-home-from-the-first-use.md)).

- **Before writing**: search the organization. If the capability exists, use it or extend it.
- **It could serve another product, tool or pipeline**: build it in its shared home at once, with a clear contract. It neither names nor imports its first consumer; what differs between consumers arrives as an input.
- **It can only ever serve its one feature**: co-locate it with that feature.
- **The same logic is already in two places**: that is a defect. Extract it and have every consumer import it, in the same change. When the consumers are in different repositories, follow [ADR 0012](https://github.com/melodic-software/standards/blob/main/docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md).

General-purpose is about the interface, not the feature list: "Design an interface that is generic enough to be used for other purposes besides today's needs", but "Don't create a lot of specific features that aren't needed now" ([Ousterhout](https://web.stanford.edu/~ouster/cgi-bin/cs190-winter18/lecture.php?topic=modularDesign)). A test that uses the unit with inputs its first consumer does not have proves the independence.

Code that looks alike but follows different rules is not the same logic and stays separate; the consolidation tests in `reference-dont-duplicate.md` decide.

## Name a shared unit for its capability, not its callers

A shared unit is named for what it does: `process-management`, not `webhook-helpers`. Banned names are the grab-bags: `utils`, `common`, `helpers`, `misc`. A name that would be a topic rather than a capability signals the wrong boundary. Each shared unit names a single owner; concern-specific logic stays in the concern's own unit, not in the shared tier.

## One-way dependency direction

Consumers depend on shared units; shared units depend on other shared units; a shared unit never depends back on a consumer. Possible reuse decides that code is shared; the *ownership* test decides who owns it. When "who changes this when it changes?" names one existing unit, that unit offers the capability on its contract and stays a healthy deep module, however many consumers it has. Otherwise the capability becomes a shared unit of its own. Folding a wrong abstraction back into its one real owner is low-ceremony and preferred over preserving it.

## The contract is behavior, not files

Every unit has a declared entry surface: the scripts, functions, or manifest entries that external consumers may target. Everything else is private: internal helpers, templates, schemas, and data files live behind the entry surface in private subdirectories. An external reference reaching past the surface into an internal schema or helper is the same anti-pattern as reading another component's private database.

Three classes of artifact follow from this:

1. **Unit-private**: lives inside its owner, reachable only from within.
2. **Unit-owned contract**: lives on the owner's declared entry surface.
3. **Shared capability**: a unit of its own in the shared tier, for a capability that no existing unit naturally owns.

Co-located tests are never contract, wherever they sit. Publishing a unit's internal *data* file as contract (a catalog read by CI, say) is legal but rare and deliberate: the default for data is private behind a facade.

## Breaking versus non-breaking change

- **Non-breaking (additive)**: a new entry point, a new optional flag, a new field. Ship freely.
- **Breaking**: renaming, removing, or changing the semantics of any contract surface. A breaking change carries its consumers: the same change updates every calling site and runs their tests.

There is no versioning of internal surfaces: no parallel old-and-new entry points, no `v2` alongside `v1`. Version control holds the history; the change replaces the surface rather than duplicating it. (Externally published contracts, such as packages and HTTP APIs, are the exception and follow expand-and-contract; see `../review/architecture.md`.)

## Orphans and deliberate duplication

A zero-consumer unit defaults to deletion: version control preserves it. Keeping an orphan requires a named justification recorded with it.

The same logic never has two copies, documented or not. Code that looks alike but follows different rules, or belongs to different bounded contexts (T1 and T2 in `reference-dont-duplicate.md`), stays separate, and a decision record says why when a reader would take it for a copy. Between repositories, only the files that [ADR 0012](https://github.com/melodic-software/standards/blob/main/docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md#files-that-may-be-copied) names may be copied.

## Related

- When an abstraction is speculative or wrong: see `simpler-code.md`.
- Naming shared units and their entry points: see `naming.md`.
