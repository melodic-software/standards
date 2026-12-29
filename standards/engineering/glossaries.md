# Glossaries

A glossary says what the words of a repository mean, so that people, agents and code use one word for one thing. It holds the words a reader would otherwise misread: a word with a special meaning here, a word with two meanings, or one of several names for the same thing. File names, links and doubled entries can be checked by a tool; whether a word needs an entry is a judgment.

## Files and format

File names, map and entries follow Matt Pocock's [`GLOSSARY-FORMAT.md`](https://github.com/mattpocock/skills/blob/688f28b1fffc493a91d0d92f4a41ec1a8a853194/skills/engineering/domain-modeling/GLOSSARY-FORMAT.md). One `GLOSSARY.md` at the root is enough until a module has terms of its own. Then that module's folder gets its own `GLOSSARY.md`, and a `GLOSSARY-MAP.md` at the root links every glossary. The link is pinned, so an upstream change counts only when this page adopts it.

We differ from that format, or add to it, in four points:

- An entry is a heading with its text below, not bold text, because [GitHub gives only headings an automatic anchor](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#section-links) and other files link to single entries.
- Rejected names follow a plain `Avoid:`, because our Markdown lint refuses the emphasis marks of the original.
- Terms of the whole repository, which no single module owns, stay in the root `GLOSSARY.md`. The map lists it like the others.
- A term has one entry. A word that means something else in another module gets an entry there too, and the map names both under `Relationships`. A term that several repositories use has its one entry in the repository that owns it; the others add no entry and link to it in their glossary's intro.

## Keep it lean

Only terms that remove ambiguity at naming boundaries (modules, schemas, enums, CLI commands, issue titles) earn an entry. Create glossaries lazily: add one only after a real naming clash or project-specific meaning has caused confusion, never upfront.

Apply these seven pruning rules whenever editing or auditing a glossary — if any rule triggers, delete, merge, or relocate the entry:

1. **Implementation-detail leak:** Remove internal class, table, file, route, or config-key names and specs. Define what a concept *is* in one or two sentences, not how it is built.
2. **Defined elsewhere (environment as SSOT):** Remove any word already defined by a JSON schema, enum, CLI `--help`, data file, shipped skill, or another repository's standard or glossary; link to the owning authority in the intro instead, as a [term shared across repositories](#files-and-format) does.
3. **Too general or everyday:** Remove generic programming terms and ordinary English words used in their usual sense (general trade vocabulary belongs in [`agent-prompts/prompts/vocabulary/`](https://github.com/melodic-software/agent-prompts/tree/main/prompts/vocabulary), not a repository glossary).
4. **Dead or unreferenced** entries include those flagged by the [`unreferenced-term` check](https://github.com/melodic-software/standards/blob/main/components/glossary-policy/README.md#checked-rules) and those whose concept the code has removed, even if the name still appears.
5. **Disguised rules or decisions** belong outside the glossary. Move business rules to code and tests. For architectural rationale or history, use the [`/architecture:adr` skill](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/architecture/skills/adr/SKILL.md) to decide whether to write an ADR. The [ADR standard](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-decision-records.md) specifies where it lives and what it contains.
6. **Code rename beats a glossary entry:** When an entry only exists to explain away a misleading symbol name in code, fix or file the code rename and delete the entry.
7. **One canonical word and prune before splitting:** Merge duplicate entries and retire secondary synonyms (`Also called:` aliases) into plain `Avoid:`. Delete any sentence that adds no behavioral constraint, and prune a bloated glossary before splitting it into a `GLOSSARY-MAP.md`.

## Use and upkeep

- A glossary term follows [one word per concept](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md#use-the-fields-established-word); the glossary is where that word is written down.
- When the glossary and the code disagree, fix one of them. Drift between what people say and what the code says makes both misleading.
- The change that renames or removes a concept also updates or removes its entry.
- Whoever changes a glossary also prunes that file against the seven rules above.
- CI and preflight enforce the [mechanical rules](https://github.com/melodic-software/standards/blob/main/components/glossary-policy/README.md#checked-rules). Mirroring [architecture decision records](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-decision-records.md#approval-and-pruning), semantic pruning, renames, and code-vs-glossary contradictions require owner sign-off (Tier 3 per [autonomy boundaries](https://github.com/melodic-software/standards/blob/main/standards/process/autonomy-boundaries.md)), and periodic sweeps are report-only: unattended runs report candidates and never rewrite semantic entries on their own.
- Delete a glossary without entries, and its line in the map.
