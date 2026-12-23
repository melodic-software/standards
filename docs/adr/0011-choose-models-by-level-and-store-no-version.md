# Choose models by level, and store no model version

Automation asks for a level, not for a model. There are four levels, and each one stands for a word that Claude Code turns into a current model: `fast` is `haiku`, `balanced` is `sonnet`, `strong` is `opus` and `frontier` is `best`. Anthropic [moves these words](https://code.claude.com/docs/en/model-config#version-history) to newer models, so nothing that we store goes stale with each release.

## Considered options

- **A catalog of exact models with their prices and limits.** The earlier approach. It copies facts that the vendors own, and it needs a scheduled job, a generator and tests to stay right.
- **Pin an exact version for each level.** A run is easier to repeat, but every release needs an edit.
- **Use `fable` for `frontier`.** It [costs more](https://platform.claude.com/docs/en/about-claude/pricing), and on 2026-12-23 [independent scores](https://artificialanalysis.ai/leaderboards/models) put Opus first, although [Anthropic](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model#model-selection-matrix) names Fable for the highest capability. Anthropic's [task table](https://claude.dev/blog/which-claude-model-should-you-build-with#pick-a-model-by-task), written for the Opus before the current one, also starts deep research and leading many subagents on Fable.

## Consequences

- `frontier` means the model that leads now. No word follows the leader by itself, so a person changes the word of this level when another model leads.
- A word can move to a new model with no change or review in our repositories. A new model does not by itself discard an earlier review result.
- A repository can set only the levels that the [settings schema](https://github.com/melodic-software/ci-workflows/blob/main/schemas/v1/automation.schema.json) accepts.
