# Team prompt storage

How the organization stores and shares reusable team prompts: the harness-agnostic artifact form,
the reach tiers that decide where a prompt lives, and the boundary between portable Markdown prompts
and opt-in harness packaging. This is a reasoning-only convention: it owns *where and how* a
shareable prompt is authored and distributed across repositories; it does not own the prompt's body,
any marketplace migration gate, or tool-specific product semantics. Those live in the repositories
and upstream docs this playbook cites rather than restates (see
[`../engineering/reference-dont-duplicate.md`](../engineering/reference-dont-duplicate.md)).

## A team prompt is committed Markdown

The default storage form for a reusable team prompt is a harness-agnostic Markdown document in
version control: a repository doc or runbook for prompts tied to one codebase, or a portable prompt
slice in [`melodic-software/agent-prompts`](https://github.com/melodic-software/agent-prompts) for
prompts shared across repositories. Distribution is git (`git pull` or fetching raw Markdown from
`main` or a pinned commit): no hidden tool-specific directory, parallel registry, or local-only
store. A prompt that only exists in chat history, a wiki page, or an uncommitted local file is not
a shareable team prompt under this convention.

## Tiers by reach

Where a prompt is authored follows who it is for and how broadly it applies:

| Reach | Location | Notes |
|---|---|---|
| Repo-specific | That repository's `docs/` or `runbooks/` | Default for prompts and procedures tied to one codebase or its workflows; readable by any person or agent harness without tool-specific wiring. |
| Org-wide reusable | [`melodic-software/agent-prompts`](https://github.com/melodic-software/agent-prompts) (`prompts/`, `starters/`, `tasks/`) | Default for portable cross-repository operating prompts, starter templates, and saved task prompts; optional single-harness overlays stay separated under `tasks/<slug>/harnesses/`. |
| Org-authoritative policy | `melodic-software/standards` (`standards/`) | Reasoning-only engineering, review, and process conventions referenced by repositories and agents, not a general prompt catalog. |
| Marketplace plugin skills | `melodic-software/claude-code-plugins` | Opt-in packaging for consumers of the Claude Code plugin marketplace under its normal migration gate, not a default storage tier for org repositories or personal dotfiles. |

Pick the narrowest tier that fits. Promote upward only when reach genuinely expands; do not park
repo-specific prompts in `agent-prompts`, `standards`, or marketplace tiers to avoid committing them
where they belong.

## Harness packaging and entrypoints

When a prompt is packaged for a specific harness (such as an Agent Skill or marketplace plugin),
keep harness-specific frontmatter and invocation controls at that packaging boundary rather than
making org repositories depend on them:

- **Frontmatter portability is upstream-owned.** Extension fields such as `disable-model-invocation`
  are not part of the portable Agent Skills frontmatter surface. Check the upstream
  [Agent Skills](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview) spec at
  read time rather than treating any field list here as durable, and keep model-invocation choices
  consistent with [`tool-use.md`](../../guidance/ai/tool-use.md).
- **Deep links are entrypoints, not distribution.** Harness deep links surface an already-committed
  prompt for shells or dashboards; they do not replace git as the distribution channel, never embed
  a prompt body, and are stripped by GitHub Markdown rendering (for example `claude-cli://`).

## Related

- [`melodic-software/agent-prompts`](https://github.com/melodic-software/agent-prompts): vendor-agnostic operating prompts, starters, and saved task prompts with optional harness overlays.
- [`../engineering/shareable-artifact-design.md`](../engineering/shareable-artifact-design.md): consumer tiers and explicit adoption for artifacts built to be shared.
- [`../engineering/reference-dont-duplicate.md`](../engineering/reference-dont-duplicate.md): why this playbook cites upstream docs and fleet locations instead of restating them.
- [`../engineering/deterministic-artifact-scaffolding.md`](../engineering/deterministic-artifact-scaffolding.md): harness scaffolds remain product behavior; no org-wide skeleton catalog here.
