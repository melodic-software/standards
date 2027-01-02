# Global agent settings

[`preferences.json`](preferences.json) holds the owner's settings that apply in every agent session, local or in the cloud. Edit them only there, then run `npm run render:global-agent-settings`.

## Structure

- **Shared preferences:** the top-level keys describe what the owner wants, without naming a tool. One adapter per tool in [`adapters/`](adapters) translates them.
- **Native settings:** `native` holds settings that only one tool has, in that tool's own format.
- **Rendered files:** [`rendered/`](rendered) holds one file per tool and format, so a reader needs no program. A test fails when they are stale.

| Preference | Claude Code | Codex | Antigravity CLI |
| --- | --- | --- | --- |
| `answerLength` | `outputStyle` | `model_verbosity` | Not translated |
| `memoryAcrossSessions` | `autoMemoryEnabled` | `features.memories` | Not translated |
| `unreadableFiles` | `Read` deny rules | Not translated | Not translated: [rules take paths, not patterns](https://antigravity.google/docs/permissions) |
| `refusedCommands` | Deny rules, also with options between the words, and with a path before a program whose name ends in `.exe` | [`prefix_rule` entries](https://learn.chatgpt.com/docs/agent-configuration/rules) in `codex.rules`, only for a [command of one word](#commands-that-codex-does-not-refuse) | Deny rules that match only the first words. A command refused by another argument than an option is left out |

**Claude Code refuses merges through the API**, because these calls can skip required checks without a warning, depending on the rights of the login. `gh pr merge` without `--admin` respects the checks. The rules prevent mistakes; they are no security boundary, because a script can still make the call. Codex and Antigravity CLI do not refuse them. A `gh` command that only quotes such a call is refused too: pass the text with `--body-file`.

**Only workflows make releases**, so Claude Code and Antigravity CLI refuse `gh release create`, its alias `gh release new`, and `gh release upload`. Pushing a new version tag starts such a workflow, so [auto mode](https://code.claude.com/docs/en/auto-mode-config) of Claude Code allows it in this organization's repositories when the tagged commit is on main and its checks passed. Images, videos, reports and logs have [their own place](../../standards/process/filing-prs-and-issues.md#evidence).

**Claude Code publishes no artifact pages**, because a deny rule refuses the `Artifact` tool. `enableArtifact` stays `true`: with `false`, a session also loses [its folder for temporary files](https://code.claude.com/docs/en/claude-directory#session-scratchpad-directory), and agents leave files all over `/tmp`.

**Agents open web pages with `playwright-cli`, and show the owner a page with `xdg-open`.** `dotfiles` makes `xdg-open` open the default browser of Windows. Claude Code refuses `msedge.exe` and `chrome.exe`, also after a path with `/` and through `Start-Process`, `powershell.exe` or `cmd.exe`. A command that only mentions a path to one of these programs is refused too: pass such text in a file. Codex and Antigravity CLI refuse only a direct start of the browser. The optional `reason` of a refused command says what to do instead. Codex shows it with the refusal; the other tools have no place for it.

## Commands that Codex does not refuse

Codex compares only the first words of a command with a rule, and its documentation calls rules experimental. An `argument` can stand anywhere, and options can stand before the second word, as in `gh -R acme/demo release create`. A rule for such a command would miss calls, so the adapter writes none and lists the command in [`codex-not-enforced.json`](rendered/codex-not-enforced.json).

No tool loads `codex.rules` from here: placing it in `~/.codex/rules/` belongs in `dotfiles`.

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
