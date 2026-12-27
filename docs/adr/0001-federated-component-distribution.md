# Give each shared concern one owning repository and never patch its copies

Copying shared quality policy across repositories caused drift and blurred ownership. Each concern now has one owner under [Ownership boundaries](../../README.md#ownership-boundaries), consumed by reference or at run time where tools allow and synced byte for byte otherwise. Every managed file is whole-file synced or wholly locally owned, with no partial merge layer.

## Considered options

- **Copies in a generic `modules/` tree.** Earlier approach; unrelated capabilities were mixed and copies drifted.
- **Append files merged at sync.** Partly merged copies would diverge silently without a consumer-only need.
- **Consumer-side templates, receipts, or lockfiles.** Duplicates bookkeeping that the sync manifest already owns.
- **Keep Claude Code audit plugins here.** Would impose org policy on external adopters; they ship from [`claude-code-plugins`](https://github.com/melodic-software/claude-code-plugins) with yielding defaults.
- **Load shared git hooks from `claude-code-plugins`.** Earlier approach; hosting them here removes any dependency on an agent tool.

## Consequences

- Run-time readers follow `main`, so merges propagate without consumer pull requests—and a broken merge reaches every reader at once.
- Hand-editing a managed copy fails the consumer's pull request; local extensions live only in separate files where the tool layers them.
