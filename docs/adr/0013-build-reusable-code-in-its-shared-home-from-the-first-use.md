# Build reusable code in its shared home from the first use

Most of what the organization builds, such as tools, pipelines and product building blocks, is needed again. Waiting for a second consumer let shared logic tangle with its first consumer until separating them became costly, and allowed a pasted copy in the meantime. So code that could serve another product, tool or pipeline starts in its shared home with an interface free of its first consumer. [Where shared code lives and how others use it](0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md) is unchanged.

## Considered options

- **Share at the second consumer.** The earlier approach; it avoids [the wrong abstraction](https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction), but consumer-specific assumptions harden before the second one arrives.
- **Share at the third occurrence.** Accepts two copies that must be corrected together.
- **Make everything shared and configurable.** Adds options nobody uses.

## Consequences

- An anticipated consumer can be misjudged. The unit therefore gets a general interface without options nobody can name a use for, and a test with inputs its first consumer does not have.
- Reviews no longer flag a shared unit for having one consumer. They flag reusable code left inside one feature.
- Repositories that share from the first use by their own decision record no longer need it as an exception.
