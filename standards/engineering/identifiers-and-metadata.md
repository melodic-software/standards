# Identifiers and metadata

What something is called, who owns it and what state it is in all change. What refers to it must not break when they do. So each thing has one permanent identifier, and everything changeable about it is data. Whether a fact can change is a judgment; whether an identifier exists, is unique and is used in place of the title can be checked by a tool.

## Paths are points of coupling

- Imports, scripts, settings, saved data and links depend on file and folder names, so a rename spreads. Treat a path like a public interface.
- Nothing that can be renamed, split, merged or redesigned goes into a path, and no code builds a path from a title or reads meaning out of one.
- One catalog is generated from the metadata, and people, tools and agents find content through it. A tool knows the schema, never a specific item.
- A tool that edits items reads and writes that one source through its schema, never a second copy, and a round trip loses nothing: what the edit did not touch comes back unchanged.

## Permanent identifiers

- Everything that can be renamed has an identifier that carries no meaning, as a surrogate key does in a database. It never changes and is never reused, even after the thing is deleted.
- **People or agents type it** (a product, a character, a place): a short, neutral word. It must not hint at the title.
- **Programs create it** (a recording, a comment, a run): a UUID, version 7 where creation order helps ([RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html)).
- Content that can be renamed or redesigned, such as a product, character or place, gets a folder named with its identifier. A description is no safer than a title: its kind, role or idea can change too.
- Refer to a thing by its identifier only. Look its title up when showing it; never store a copy.
- An earlier identifier is kept only where saved data needs it to load, in one list beside the current one.

A module is different from content: its capability is its identity, so it is [named for what it does](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md). If the capability changes, it is another module.

A name that is already the public contract, such as a package, a command or a repository, is its own identifier: change it only as a [breaking change](https://github.com/melodic-software/standards/blob/main/standards/engineering/code-organization.md#breaking-versus-non-breaking-change).

## Metadata is data

- Title, status, owner, date, version, order, category, tags, author, license and origin stay out of file names, folder names and folder structure.
- They are stored as structured data with a schema, keyed by the identifier, beside the thing they describe. Lists and indexes are generated from them.
- A folder tree expresses one grouping. Use the one that changes least, and express every other grouping as metadata.
- A place or name that a tool or standard dictates is kept, such as a numbered decision record or a dated log.

The rename test: every title, category and owner can change without moving a file or editing code.
