# Global agent instructions

This component holds the owner's working rules for every agent session. Edit them only here, then run `npm run render:global-agent-instructions`.

| Source | Holds | Goes into |
| --- | --- | --- |
| [`instructions.md`](instructions.md) | Rules for every place | Both texts |
| [`local.md`](local.md) | Rules that need the owner at the computer | [`rendered/local.md`](rendered/local.md) |
| `cloud.md`, created with its first rule | Rules that only make sense in the cloud | [`rendered/cloud.md`](rendered/cloud.md) |

Each rendered text has the shared rules and those of its place, in alphabetical order under the same sections. A test fails when a rendered text is stale, or when a rule name is used twice.

**Which source:** `instructions.md`, unless the rule can't be followed in one of the two places.

## Delivery

Every place downloads its text from `main` when it needs it, so no repository holds a copy.

| Place | Text | Reader | When a change arrives |
| --- | --- | --- | --- |
| The owner's computers | `local.md` | `dotfiles`, through a chezmoi external | At the next nightly apply |
| Agents started by `ci-workflows` | `cloud.md` | The step that prepares a run | At the next run |
| Claude Code cloud sessions | `cloud.md` | [`setup.sh`](../cloud-environment/README.md#global-agent-instructions) | When the environment cache is rebuilt, after about two days |

A failed download on a computer keeps the last text.

## Admission

- **What qualifies:** a rule that applies in every repository and describes how the owner works. One computer's own tools belong in `dotfiles`. What only one repository needs belongs in its `AGENTS.md`. Longer or occasional guidance belongs in a skill, which loads on demand.
- **Evidence:** a new or changed rule needs a test that shows better results on the hard cases and no loss on the others. [`evals/`](evals/README.md) has the process, the cases and the final test.
- **Terminology:** before the final test, one pass over every new or changed text. It uses the terms of art of its field, checked against sources; one term per concept, the same as in the other rules; no overlap with another rule; and as few words as the meaning allows.
- **Limit:** `maxLines` and `maxBytes` in [`automation.json`](../../automation.json), because every session loads the whole file. The values are the strictest that the vendors publish: Anthropic's [target per file](https://code.claude.com/docs/en/memory#write-effective-instructions), and Google's [limit per file](https://antigravity.google/docs/rules), which is below OpenAI's [default for all files together](https://developers.openai.com/codex/guides/agents-md). A test of a longer text decides whether to change them.
- **Public:** this repository is public, so the text names no private person, private repository, address or amount. Practitioners who publish their work may be named.

## Admission evidence

- **Live consumers:** `dotfiles` for the owner's computers, and the [cloud environment](../cloud-environment/README.md).
- **Owner and outcome:** the owner of the rules. Every agent session in one place starts with the same text. To roll back, revert the change here.
- **Delivery boundary:** read from `main`, which [ADR 0012](../../docs/adr/0012-keep-shared-code-in-one-home-and-reference-it-at-a-recorded-commit.md#consequences) allows for rules. The file is text that no program runs. Whoever can merge here can instruct every agent, so branch protection is the control, and tool permissions still limit what an agent can do.
- **Alternatives and overlap:** a copy in each repository lags until its pull request merges. `AGENTS.md` of a repository holds what every contributor needs, not how one person works.
- **Legal and security fit:** first-party, no packages, no secrets.
