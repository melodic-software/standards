# Glossaries

A glossary says what the words of a repository mean, so that people, agents and code use one word for one thing. It holds the words a reader would otherwise misread: a word with a special meaning here, a word with two meanings, or one of several names for the same thing. File names, links and doubled entries can be checked by a tool; whether a word needs an entry is a judgment.

## Files and format

File names, map and entries follow Matt Pocock's [`GLOSSARY-FORMAT.md`](https://github.com/mattpocock/skills/blob/688f28b1fffc493a91d0d92f4a41ec1a8a853194/skills/engineering/domain-modeling/GLOSSARY-FORMAT.md). One `GLOSSARY.md` at the root is enough until a module has terms of its own. Then that module's folder gets its own `GLOSSARY.md`, and a `GLOSSARY-MAP.md` at the root links every glossary. The link is pinned, so an upstream change counts only when this page adopts it.

We differ from that format, or add to it, in four points:

- An entry is a heading with its text below, not bold text, because [GitHub gives only headings an automatic anchor](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#section-links) and other files link to single entries.
- Rejected names follow a plain `Avoid:`, because our Markdown lint refuses the emphasis marks of the original.
- Terms of the whole repository, which no single module owns, stay in the root `GLOSSARY.md`. The map lists it like the others.
- A term has one entry. A word that means something else in another module gets an entry there too, and the map names both under `Relationships`. A term that several repositories use is defined in one of them, and the others link to that entry.

## Keep it lean

Only terms that remove ambiguity, with no globally understood concepts and no implementation details. These stay out:

- General technical terms and everyday words in their usual sense.
- Implementation details, rules, decisions and history.
- A word that a schema, a data file or a command's help already defines.

## Use and upkeep

- Use a term the same way in conversation, documents, code and what users see.
- When the glossary and the code disagree, fix one of them. Drift between what people say and what the code says makes both misleading.
- The change that renames or removes a concept also updates or removes its entry.
- Whoever changes a glossary also prunes that file: remove an entry that should stay out, whose term nothing outside the glossaries uses, or that a clearer name in the code makes unnecessary. Merge two entries for the same thing, and list the dropped name under `Avoid:`.
- Delete a glossary without entries, and its line in the map.
