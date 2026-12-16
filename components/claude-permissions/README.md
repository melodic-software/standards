# claude-permissions

Canonical Claude Code `permissions.allow` / `permissions.deny` floor ([`claude-permissions.json`](claude-permissions.json)), distributed as data and composed by each consumer rather than overwritten as `.claude/settings.json`.

## Shape

Top-level `claudePermissions` object with `schemaVersion: 1`, `allow`, `deny`, and `withdraw`:

- **`deny` (safety floor):** Destructive git verbs (force-push, hard reset, clean, checkout/restore whole-tree discards, forced branch delete, `--no-verify`, double-force worktree remove `git *worktree remove*` `-f -f`/`--force --force`), `gh api` DELETE on org/repo/security resources, non-squash `gh pr merge` (`--admin`, `--merge`, `--rebase`, `-m`, `-r`), `gh pr review` approve and request-changes (`--approve`, `--request-changes`, `-a`, `-r`; PowerShell `-r` rows are anchored because its case-insensitive match would hit `-R`), `gh repo|gist delete`, `gh auth token`/token flags, `ruff check *--unsafe-fixes*`, bulk and self upgrades (`winget upgrade|update --all` bare and `cmd* /c` forms, `az upgrade`, `az extension add|update`, `gh extension upgrade --force`, `docker desktop update` without `--check-only`, `docker desktop restart|stop`), hook-disable env prefixes, network-share mounts, and secret-material `Read()` patterns (`**/` forms, plus the bare `.env`, `.env.*` and `secrets/**` spellings).
  - No row covers another: a row that another row of the same tool matches in every case is dropped (enforced by `claude-permissions.test.sh`). The check matches case-sensitively, so a PowerShell row that only a case-insensitive match covers stays. The exception is the rows the [harness-config baseline](https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/harness-config/skills/audit/reference/required-permissions.md) checks by exact string.
  - `~/.claude.json` and `.claude/settings.local.json` are excluded because `Read()` deny also blocks `Edit`/`Write` on the same path without stopping subprocess reads.
  - Every `Bash(git <subcommand> ...)` deny row has a `Bash(git -C * <subcommand> ...)` twin (enforced by `claude-permissions.test.sh`), plus `git -c *=* *`, `git -C * -c *=* *`, `--config-env*`, and `--exec-path*` denies. A row whose only wildcard is a trailing `*` after a space also matches the bare command, which its two-wildcard twin does not, so it also has a bare twin (`git -C * clean -f`) unless git rejects that bare form or it changes nothing. The `-c` rows need a word after the value, so a trailing `-c ...=...` belonging to another subcommand (`git -C x grep -c -E 'a=b'`) does not match. `git add * -f *` stays despite matching other commands' `-f` (compound `gh api -f`, paths holding ` -f `), because no anchored row denies a force flag between paths. `allow` carries no `-C` twins because `*` matches git global options.
  - Every `Bash(gh api ... DELETE ...)` deny row has a `PowerShell(...)` twin and a sample DELETE call in `claude-permissions.test.sh`, which checks that the row denies it (in PowerShell, with the method in lowercase too) and leaves the same call with `GET` to the classifier.
  - `--force-with-lease` is enforced by the `guardrails` `block-dangerous-git` `PreToolUse` hook rather than `deny`, because globs cannot distinguish immutable object-id `<expect>` values from movable ref names.
  - Path-scoped `git restore <path>` and non-double-force `git worktree remove` go to the classifier/hooks rather than `allow` or catch-all `deny`.
- **`allow`:** Routine non-destructive working verbs (`git pull`, `gh` SDLC verbs like `gh pr merge`/`close`/`reopen`/`ready`/`update-branch`, `gh run cancel`, read-only `gh` queries, and third-party linters) that Claude Code does not pre-approve.
  - Built-in read-only `git` commands are omitted (Claude Code runs them promptless even under `autoMode.classifyAllShell: true`).
  - Blanket test runners, `git checkout` (its pathspec form discards edits), `git worktree prune`, `pages-publish`, `gh issue develop`, `gh run rerun`, `gh api` writes, `gh secret set`, `gh workflow run`, `gh release create|edit|upload`, `gh auth status`, literal `${CLAUDE_PLUGIN_ROOT}` paths, and bare plugin wrapper names stay out of `allow`.
  - Under `autoMode.classifyAllShell: true`, shell `allow` rules are suspended (use `autoMode.allow` in user/managed settings), while non-shell `WebFetch(domain:...)` allows, built-in read-only commands, and all `deny` rules stay active.
- **`withdraw`:** Exact-string tombstones for rows retired from `allow` so union-based composers evict previously granted entries without removing genuinely local rules. Entries are append-only except on explicit re-grant so machines that skip updates still evict retired permissions; `allow` and `withdraw` must stay disjoint (enforced by `claude-permissions.test.sh`), so re-granting a withdrawn row deletes its tombstone in the same PR. `withdraw` applies to `allow` only (not `deny`).

## Composition model

- **User layer:** `dotfiles` materializes `claude-permissions.json` into chezmoi data; `~/.claude/settings.json` unions `allow`/`deny` and subtracts `withdraw` from `allow`.
- **Cloud layer:** [cloud-environment](../cloud-environment/README.md#permission-floor) fetches this file at snapshot build time and applies the same union + `withdraw` subtraction.
- **Machine layer (deferred):** Triggered only if fleet machines become multi-operator or adopt org managed-settings deployment.
- **Repo layer:** Project settings may layer additional rules without weakening the `deny` floor.

## Threat model

Positional glob matching pins common destructive and secret-reading spellings as one defense-in-depth layer alongside the permission classifier, `PreToolUse` hooks, and remote branch rulesets. It cannot enumerate every shell flag permutation (e.g., bundled short flags or PowerShell `-r <N>` before a positional arg); add observed real-session spellings on sight rather than pursuing adversarial enumeration.

## Change discipline

- **`deny` additions:** Ship on sight.
- **`allow` additions:** Require observed prompt evidence or reviewed unattended-lane need (use `autoMode.allow` instead if the target session runs `classifyAllShell: true`).
- **`allow` removals:** Must land with the exact removed string added to `withdraw`, backed by one of four proofs:
  1. Built-in read-only coverage, verified empirically (with the binary on `PATH` and empty `permission_denials`):

     ```sh
     claude -p 'Run this exact shell command and report nothing else: <command>' \
       --setting-sources "" --permission-mode default --output-format json
     ```

  2. Proven non-resolving binary (`command -v <name>` / `Get-Command` failure recorded in the PR).
  3. Reviewed move into prose `autoMode` because conditions cannot be expressed as a glob.
  4. Owner-approved tightening: the row pre-approved a write the classifier should review (decision quoted in the PR).
