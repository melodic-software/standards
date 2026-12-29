# Model levels

[`levels.json`](levels.json) maps each capability level to an unversioned Claude Code [model alias](https://code.claude.com/docs/en/model-config#model-aliases) so automation asks for a level, never a pinned model version, avoiding release churn in repository config. A maintainer updates `levels.json` when the leading model for `frontier` changes.

## What each level is for

A level is a trade of speed, cost and intelligence. Ask for the lowest level that does the work well.

| Level | What it trades | What it is for |
| - | - | - |
| `fast` | The least intelligence, for the shortest wait and the lowest price | Simple work in large numbers, where a check catches a wrong answer |
| `balanced` | Some intelligence, for less time and money than `strong` | Well-scoped work: the goal is clear, no design decision is open, and a check decides whether the result is right |
| `strong` | Time and money, for the judgment that complex work needs | Work with many steps or open decisions, and the work of leading other agents. Start here when unsure |
| `frontier` | Whatever time and money the leading model costs, for the most intelligence | Work where a mistake costs the most, such as security |

The order never changes, but two neighboring levels can stand for the same model. Name the level that the work needs, not the model that you expect.

The first three rows follow the speed and cost order of Anthropic's [model selection matrix](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model#model-selection-matrix). For `frontier`, we currently map to `best` rather than `fable`: `fable` [costs more](https://platform.claude.com/docs/en/about-claude/pricing), and [independent scores](https://artificialanalysis.ai/leaderboards/models) (reviewed 2026-12-23) put Opus first even though Anthropic's selection matrix and [task table](https://claude.dev/blog/which-claude-model-should-you-build-with#pick-a-model-by-task) name Fable for the highest capability, deep research, and leading many subagents. The rest is our judgment.

## Where the file goes

The sync carries the file to `melodic-software/ci-workflows`. Edit it here, never there.
