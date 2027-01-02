# Agent design

## Design and build

- Use scripts, tools or fixed templates for every judgment-free step and spend model reasoning only where judgment is needed, but only when the script safely handles every foreseeable case. Prefer shipped, tested, fast helper scripts over improvised ones, and give scripts over changing input a drift check.

## Design and operate

- Scale orchestration to the work, without an arbitrary limit on parallel threads. Delegate when the work splits into independent pieces that each need their own context (for example, code exploration and external research), with subagents returning only what is needed; otherwise work directly. Tools behave the same interactively, autonomously, in the cloud and in CI.

## Design and review

- Rely on deterministic tests and completion checks by default; add a separate fresh-context verifier (judging recorded evidence against criteria and intent, given the research behind the choices rather than the author's reasoning) only for high-risk, ambiguous, or non-mechanically-verifiable changes where evals show it pays off. For contested decisions, have a few strong agents challenge the plan. Add a second-vendor AI reviewer beside the primary only where an eval shows its marginal catch rate repays its cost (see [`ai-review-bot-composition.md`](https://github.com/melodic-software/standards/blob/main/standards/review/ai-review-bot-composition.md)), and give every delegated harness the same tools.
- AI reviewers and observers must earn their spend. A model told to find problems always finds some, so adversarial or repeated review is configurable, leaning off by default and settled by eval. An observer surfaces what the working model cannot see, sends only departures from intent or standards, batched, tracks its own per-session overhead, and returns schema-validated output. A shipped reviewer's opinionated rules are suggestions the user opts into.

## Design and plan

- Express model selection as the ordered [model levels](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#model-level) rather than static model families or versions: `balanced` for bounded mechanical work backed by an objective check, `strong` or `frontier` for orchestration and complex work, verifiers at or above the worker's level (our judgment; we found no source for this rule), and `frontier` unconditionally for security-surface work. When an eval shows that more effort on the present model is not enough, move to a stronger level (our judgment, in line with [Anthropic's advice](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model)), and send `frontier` to tasks matching its measured strengths.
- Ground role defaults and level changes in measured evals rather than hardcoded family pins. The tool that starts the agents owns the defaults of its roles. Until a role has an eval-backed override, it inherits the session model; no source supports the smallest model at high effort as a general default.
- Pick model, vendor, and effort per task by type and size from official model cards and docs, community consensus, and independent benchmarks, discounting sponsored ones, and move work to a model only when its quality ties or beats the incumbent's. Bind a subagent's level in its definition, overridable, with no global force-override. Prefer a general subagent over per-persona definitions.

## Plan and operate

- Coordinate parallel sessions through the system of record. Learn what is done from the event of its source, such as a merge, a check, a review or a comment, or from the branch, and never ask for or send status. Send a [cross-session message](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#cross-session-message) directly, without a person who copies it from one [agent client](https://github.com/melodic-software/standards/blob/main/standards/process/automation-glossary.md#agent-client) to another, and only in two cases:
  - **Request:** the work needs a decision, an answer or an action that only the other session can give. It gets one reply, which ends it. A session that cannot answer names the one that can.
  - **Notice:** a planned change may affect the work of others. It is sent once, before the change takes effect, with a link to it. It gets no reply. Each receiver judges whether its own agents are affected and tells only those.
- Before a large or unattended multi-agent run, give each session the goal and its own disjoint responsibility. Split backlogs into disjoint groups with race-safe claims. Run sweeps once at the root, never from forks.
