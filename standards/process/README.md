# Process conventions

Agent-agnostic operational standards for how work is tracked and moved, distinct from how code is written (`../engineering/`) or reviewed (`../review/`). These are reasoning-only: a person or agent reads them; skills read the files the [standards index](../README.md#standards-index) lists from `main` ([how this is consumed](../README.md#how-this-is-consumed)).

| Convention | Owns |
|---|---|
| [issue-tracker.md](issue-tracker.md) | the house style for every issue |
| [filing-prs-and-issues.md](filing-prs-and-issues.md) | what a pull request and an issue must carry; generated, so edit the sources that its header names |
| [automation-glossary.md](automation-glossary.md) | the meaning of the automation words that several repositories share |
| [agent-prompt-overrides.md](agent-prompt-overrides.md) | the opt-in organization profile for agent sessions |
| [agent-safety.md](agent-safety.md) | the safety rules every agent session and lane follows |
| [autonomy-boundaries.md](autonomy-boundaries.md) | what an agent may do alone, after review, or only with human intent |
| [cloud-orchestration.md](cloud-orchestration.md) | what may run in the cloud, and what may start without asking |
| [upstream-contributions.md](upstream-contributions.md) | filing in an external project |

## Named readers

- [`standards/README.md`](../README.md): links this folder as the process-standards catalog.
- Maintainers and authoring agents browsing `standards/process/` before adopting or updating an organization process standard.
