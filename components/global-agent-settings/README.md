# Global agent settings

[`preferences.json`](preferences.json) holds the owner's settings that apply in every agent session, local or in the cloud. Edit them only there, then run `npm run render:global-agent-settings`.

## Structure

- **Shared preferences:** the top-level keys describe what the owner wants, without naming a tool. One adapter per tool in [`adapters/`](adapters) translates them.
- **Native settings:** `native` holds settings that only one tool has, in that tool's own format.
- **Rendered files:** [`rendered/`](rendered) holds one file per tool and format, so a reader needs no program. A test fails when they are stale.

| Preference | Claude Code | Codex | Antigravity CLI | Grok Build CLI | Grok Build desktop |
| --- | --- | --- | --- | --- | --- |
| `answerLength` | `outputStyle` | `model_verbosity` | Not translated | Not translated | Not translated |
| `memoryAcrossSessions` | `autoMemoryEnabled` | `features.memories` | Not translated | `memory.enabled` and `memory_v2.enabled` | Not translated |
| `unreadableFiles` | `Read` deny rules | Not translated | Not translated: [rules take paths, not patterns](https://antigravity.google/docs/permissions) | `Read` deny rules | Not translated: [the global ignore list](https://docs.grok.com/build/agents-window/reference/ignore-file#global-ignore-files) is set only in the app |
| `refusedCommands` | Deny rules, also with options between the words | Not translated: [its rules](https://learn.chatgpt.com/docs/agent-configuration/rules) compare only the first words, so they would miss calls | Deny rules that match only the first words. A command refused by another argument than an option is left out | Deny rules, also with options between the words | Hints to auto-review, which [steer and do not enforce](https://docs.grok.com/build/agents-window/reference/permissions#autorun-configuration) |

**Claude Code and the Grok Build command line refuse merges through the API**, because these calls can skip required checks without a warning, depending on the rights of the login. `gh pr merge` without `--admin` respects the checks. The rules prevent mistakes; they are no security boundary, because a script can still make the call. The Grok Build desktop app is only steered away from them. Codex and Antigravity CLI do not refuse them. A `gh` command that only quotes such a call is refused too: pass the text with `--body-file`.

**Workflows make the releases**, and no setting refuses one made by hand. Pushing a new version tag starts such a workflow, so [auto mode](https://code.claude.com/docs/en/auto-mode-config) of Claude Code allows it in this organization's repositories when the tagged commit is on main and its checks passed. Images, videos, reports and logs have [their own place](../../standards/process/filing-prs-and-issues.md#evidence).

**Claude Code publishes no artifact pages**, because a deny rule refuses the `Artifact` tool. `enableArtifact` stays `true`: with `false`, a session also loses [its folder for temporary files](https://code.claude.com/docs/en/claude-directory#session-scratchpad-directory), and agents leave files all over `/tmp`.

**Grok Build has two files**, because its command line and its desktop app read different ones. `grok-build.toml` goes into `~/.grok/config.toml`, and `grok-build-desktop.json` into `~/.cursor/permissions.json`. The keys follow the reference that command line 2.0.31 installs in `~/.grok/docs/user-guide/`, which is newer than [the one online](https://docs.grok.com/build/settings/reference). Both memory keys are set, because the app's own switch writes `memory_v2.enabled`, which wins. The command line offers only [the models that the subscription includes](https://docs.grok.com/build/agents-window/models-and-pricing#included-models), and reads no instructions, skills, hooks, MCP servers, plugins or allow rules of Claude Code and no MCP servers of the account. The keys for Codex are reserved by the vendor and have no effect yet. The command line still applies the deny and ask rules in Claude Code's settings, which no setting turns off. `grok inspect` 2.0.31 reports `[claude_compat]` as unrecognized, although the key works.

## What belongs elsewhere

- **One computer:** paths, local servers, status line and notifications belong in `dotfiles`.
- **One run:** model, limits and sandbox of an automated run belong in `ci-workflows`.
- **Private:** this repository is public, so the file names no person, private repository or address.

## Admission evidence

- **Live consumers:** `dotfiles` reads `rendered/claude-code.json` on every computer. The [cloud environment](../cloud-environment/README.md) merges the same file into the settings of every cloud session. `ci-workflows` is planned.
- **Owner and outcome:** the owner of the settings. One change reaches every place. To roll back, revert the change here.
- **Delivery boundary:** the rendered files are data that no program runs. They include access rules, so branch protection is the control.
- **Alternatives and overlap:** [Rulesync](https://github.com/dyoshikawa/rulesync) 58.0.0, tested on 2026-12-30, translates access rules but has no setting for output style, memory or effort. It published 12 major versions between 2026-12-12 and 2026-12-29.
- **Legal and security fit:** first-party, no packages, no secrets.
