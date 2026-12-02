# claude-permissions

The fleet's reviewed Claude Code permission floor: one canonical `permissions.allow` /
`permissions.deny` set for agent sessions, distributed as data and composed into each
consumer's live settings by that consumer's own mechanism, never merged by the sync engine.

Boris Cherny's step-2 guardrail names the need verbatim: "Pre-approve common safe bash and
MCP commands in settings.json"
([source](https://docs.google.com/document/d/1R91ayvj7uvlxgNi--__2-Bf3w8x5r1nF-xIBN7ds8Ns/edit)).

## Shape

`claude-permissions.json`: one top-level `claudePermissions` object (a unique key, because
the primary consumer merges the file into a shared template-data namespace) carrying
`schemaVersion`, `allow`, `deny`, and `withdraw`:

- **`deny`** is the safety floor: destructive git verbs (force-push, hard reset, clean,
  checkout/restore discards, forced branch deletion, `--no-verify` hook bypass) in both
  `Bash()` and `PowerShell()` rule spellings, bare and starred argument forms; the `gh api`
  DELETE surface for org/repo/security-critical resources; hook-disable environment
  prefixes; network-share mounts; and secret-material `Read()` patterns (key files, env
  files, credential stores) in both bare and `**/`-prefixed forms. The union is
  deliberately the STRICTEST observed form of each rule.

  **`~/.claude.json` is deliberately not on the floor.** It was, in both the `**/` and
  home-anchored spellings, and both rows were retired for the reason the
  `settings.local.json` rows below were: a `Read` deny also blocks Edit and Write on the
  same path, so the rows blocked the documented way to *manage* the file rather than only
  reads of it. They also never denied a determined reader, because official docs record
  that a Read/Edit denial does not apply to a subprocess that opens the file itself, which
  remains the expressible diagnostic path. `Read()` rules are path/glob only, so no rule
  could keep the sign-in session and MCP server fields denied while leaving the rest
  reachable; the choice was all or nothing, and a rule that stops first-class tools while
  leaving a one-line subprocess read open is not a security boundary. The file still holds
  sign-in session state and MCP server configuration, and that material is now protected by
  operator judgment rather than by a floor rule that could not express the distinction.
  Consumers wanting the old posture can re-add either spelling to their own `deny`.

  **`.claude/settings.local.json` is deliberately not on the floor.** Official settings
  docs classify it as personal project overrides and the save target for "Yes, and don't
  ask again" approvals and `skillOverrides`, not a credential store. A `Read` deny also
  blocks Edit and Write on the same path
  (<https://code.claude.com/docs/en/permissions>, "Read and Edit"), so those rows
  prevented the documented way to manage project-local rules. Relative path rules
  additionally fail to match a parent-directory file, and Claude Code stores this file
  at the repository root even when the session starts in a subdirectory — so the
  coverage was incomplete in the sessions that matter. `Read()` rules are path/glob
  only; there is no JSON-key filter that could keep MCP/OAuth fields denied while
  exposing `skillUsage` counters. Those counters live in `.claude.json`, which is no
  longer denied at all (see the entry above), so the point is now moot rather than a
  residual: nothing in this floor distinguishes one key of that file from another.
- **`allow`** lists the grants an unattended agent loop needs that no built-in mechanism carries:
  the routine non-destructive working verbs (add, commit, non-force push, pull,
  checkout/switch, PR and issue CRUD), and the read-only
  inspection commands
  Claude Code does *not* pre-approve: every `gh` verb (read-only ones included) and every
  third-party linter. Force/destructive spellings stay covered by `deny`, which always
  wins, with one deliberate carve-out below.

  **`pages-publish` is covered because it enforces its own rules.** The cloud-environment
  uploader accepts only a builder-stamped page under the temp dir, refuses the credential
  shapes it lists before any network call, and sends pages holding machine paths to the
  private host; the upload host scans again and binds
  (see `components/cloud-environment/README.md`).

  **Test-suite invocations are deliberately absent.** A test runner executes whatever test
  files are on disk, and an agent session that can write files plus a blanket `pytest`
  grant compose into a general code-execution grant wearing a narrow name. No rule
  grammar can tell a test file the agent wrote this session from one the repository
  already had. Test runs are judged per session instead.

  **`gh run rerun` is deliberately absent for the same shape of reason.** The verb takes a
  bare run id, and the CLI reruns whatever that id names: a run on an unmerged branch, a
  deployment, a release workflow. A floor glob therefore cannot restrict it to flaky CI on merged
  workflow code. Reruns are judged per session until a guarded wrapper validates the
  repository, workflow, event, and ref.

  **`git pull` is covered, with its hostile spellings denied.** The wildcard would
  otherwise pre-approve `git pull --no-verify` (git documents it as bypassing the pre-merge
  and commit-msg hooks) and `git pull --force`/`-f`/`+<refspec>` (a forced overwrite of the
  local ref, same as the fetch forms already denied), so `deny` carries the pull spellings
  of both families, args-before-flag forms included.

  **Read-only *git* inspection is deliberately absent.** Claude Code recognizes a built-in
  set of Bash commands as read-only and runs them without a permission prompt in every
  mode; the set is not configurable and covers "read-only forms of `git`"
  (<https://code.claude.com/docs/en/permissions>, "Read-only commands"). Floor entries for
  that set are dead weight in every mode, not just under auto. Verified 2026-07-24 on
  Claude Code 2.1.219 in `default` mode with zero settings loaded: `git status`,
  `git diff`, `git log`, `git show`, `git branch`, `git branch --list`, `git ls-files`,
  `git merge-base`, and `git rev-parse`, nine spellings in all, ran promptless through both
  the `Bash` and `PowerShell` tools.

  Membership is not unconditional, so this is cheap rather than free: the same doc section
  lists carve-outs that void the built-in handling even for a member: unquoted globs on
  commands carrying write-capable flags (`git` among them), Windows UNC paths, `cd` into a
  different directory before a `git` call, output redirection, and compound commands. An
  observed instance: `git status; echo "exit status: $?"` was denied while bare
  `git status` ran. Expect occasional prompts on exotic spellings of these verbs.

  **Membership is narrow, and it is command identity, not "looks read-only."** The same
  run denied every `gh` verb (`gh pr view`, `gh issue list`, `gh label list`, `gh pr list`,
  `gh repo view`, `gh run list`, `gh run view`, `gh search`), every linter (`actionlint`,
  `check-jsonschema`, `gitleaks`, `lychee`, `ruff check`, `shellcheck`, `typos`), even
  bare `--version` and `--help` forms, and `claude plugin list`. Those rules are
  load-bearing. The documented list is explicitly non-exhaustive ("These include…"), so
  **membership must be tested, never inferred from a command being read-only in spirit.**

  **Scope limit: the shell grants are deterministic only outside auto mode.** Most allow
  entries on this floor are shell rules (`Bash()` / `PowerShell()`), and a consumer setting
  `autoMode.classifyAllShell: true` suspends *all* shell allow rules
  (<https://code.claude.com/docs/en/auto-mode-config>). In such a session the classifier
  adjudicates each of these actions on its merits and the built-in "External System Writes"
  soft_deny consent-gates the gh write verbs; clearing that for an unattended lane needs a
  prose `autoMode.allow` entry in user or managed settings, which this component does not
  carry. Consumers that route all shell through the classifier must treat this floor as the
  non-auto fallback posture and provide lane grants in prose.

  The `allow` list also carries non-shell tool rules: the `WebFetch(domain:…)` grants for
  the documentation hosts agent sessions read from. `classifyAllShell` is a shell setting,
  so it does not suspend them; they hold in auto mode as written.

  `deny` is unaffected: `classifyAllShell` suspends allow rules only, so every deny entry
  stays pre-classifier and non-overridable in every mode.

  **The two scope limits above do not collide.** `classifyAllShell` suspends *allow rules*;
  the built-in read-only set is not an allow rule but a separate pre-permission-check step
  (<https://code.claude.com/docs/en/permission-modes> enumerates `permissions.allow` rules,
  read-only Bash commands, and `PreToolUse` hook approvals as three distinct categories),
  so it survives. Verified 2026-07-24 by timing the permission decision: with
  `classifyAllShell: true` in auto mode, an allow-ruled `bash --version` took a 1536 ms
  classifier round-trip while `git status`, `git log`, and `ls` resolved in 4–5 ms:
  bimodal, with nothing in between. This is why trimming read-only git costs nothing under
  the fleet default (`permissions.defaultMode: "auto"`) while trimming anything outside
  that set would reintroduce prompts.

Allow rows that name `${CLAUDE_PLUGIN_ROOT}` match nothing. Rule text is matched literally and
the variable in a settings allow rule is never expanded, while skills run the expanded absolute
path. Their strings stay in `withdraw`. Bare plugin-wrapper names stay out of `allow` too: no fleet
plugin ships them in a `bin/`, and plugin `bin/` delivery onto the Bash tool's `PATH` is unreliable
per session
([permission-rule hygiene, Known gap](https://github.com/melodic-software/claude-code-plugins/blob/main/docs/contracts/permission-rule-hygiene/README.md#known-gap-step-1s-plugin-bin-delivery-is-unreliable-not-absent)).

### `withdraw`: tombstones for rows retired from `allow`

`withdraw` names the rows this component has retired from `allow`. It exists because the
composition that carries this floor into a consumer's live settings **unions** it, so
locally-accumulated rules survive, and a union cannot subtract. A row that has ever reached a
machine's live allow list therefore stays granted by every later apply, however long ago this file
dropped it. Measured, not theorized: the auto-mode re-derivation above retired 18 rows and all 18
remained live on the operator's machine (melodic-software/dotfiles#337). Those 18 seed the array.

Entries are exact strings, never globs: a tombstone that quietly matched more than it names would
be a second eviction gap pointing the other way. They are append-only with one exception, the
regrant: a retired row otherwise stays named for as long as any machine might still hold it, with
no reliable signal for when that stops being true. The resulting growth is storage-only: the array
is consumed by the composer and never reaches a live settings file, so it does not enter the
auto-mode classifier's prompt the way `deny` does.

**Regrant lifecycle: `allow` and `withdraw` are disjoint, and a regrant deletes its tombstone.**
The composer subtracts `withdraw` after its union, so a row present in both arrays is evicted on
the next apply no matter how recently `allow` re-added it. A tombstone that outlives its removal
silently defeats the regrant. Re-granting a previously withdrawn row therefore means, in the same
reviewed PR: delete the row's tombstone from `withdraw` and add the row back to `allow`. The
disjointness invariant (no string appears in both arrays) is enforced by
`claude-permissions.test.sh` in CI, so a regrant that forgets its tombstone fails the build instead
of failing on the fleet. The two bare-wrapper tombstones below are the standing example: when
a fleet plugin ships those wrappers in a `bin/` that reliably reaches the Bash tool's `PATH`, the end state above
re-adds those rows to `allow`, and that PR deletes their tombstones as part of the same change.

**`withdraw` is `allow`-shaped only, and deliberately does not generalize to `deny`.** The two carry
opposite hazards. `allow` accretes through the union and needs a subtract path. `deny` does not, at
the user-layer consumer: that composition force-sets `permissions.deny` from its own owned list
before unioning this floor into it, so the live array is rebuilt each apply and a `deny` removal
here already propagates. The cloud-layer consumer only unions `deny`, so a `deny` row retired here
stays in a cloud settings file until that file is built again without it. Nor should either gain a
subtract path: dotfiles#337 records that a `deny` row is rendered into
the auto-mode classifier's own prompt as a circumvention instruction, so a lever that makes dropping
one easy weakens auto mode itself. Retiring a `deny` row stays an ordinary edit to `deny`.

### `--force-with-lease` is enforced by a hook, not by `deny`

`deny` covers the force spellings it can express, but not this one. Claude Code's Bash rules are
whole-string globs with `*` as the only metacharacter, and precedence is fixed at deny → ask →
allow, so a `deny` entry cannot carry an allowlist exception
([permissions](https://code.claude.com/docs/en/permissions)). That makes the distinction this
option needs inexpressible here. git leases against the remote-tracking ref for
`--force-with-lease` and `--force-with-lease=<refname>`, which
[git-push(1)](https://git-scm.com/docs/git-push) says is "trivially defeated if some background
process is updating refs in the background". A `--force-with-lease=<refname>:<expect>` is safe only
when `<expect>` is something git cannot resolve to a newer value: an object id, or the empty string
asserting the ref must not already exist. A movable name in that slot
(`--force-with-lease=refs/heads/main:origin/main`, `:HEAD`, `:@{u}`) is resolved when the push runs,
so a background fetch advances it first and the lease passes while clobbering unseen work: the same
hole the bare form has. One glob cannot separate an object id from a ref name in that position.

A blanket `deny` here would therefore have to reject the safe form too. The precise check lives in
the `guardrails` plugin's `block-dangerous-git` PreToolUse hook instead, which parses the argv,
requires an immutable `<expect>`, and also honors `--force-if-includes` and the last-wins
negations. The docs name a PreToolUse hook as the mechanism for exactly what globs cannot express.

### Every `Bash(git <subcommand> ...)` deny row has a `git -C *` twin; no allow row does

Sessions run git as `git -C <dir> <subcommand>`, and a whole-string glob written for
`git <subcommand>` does not match that form, so without a twin a `-C` force push or
`worktree add -B` would meet only the classifier. Each such `deny` row therefore carries a
`Bash(git -C * <subcommand> ...)` twin, and `claude-permissions.test.sh` fails on a missing one
and names it. Rows already written as `git *<subcommand>` match both forms and need none.

`allow` carries no `-C` twin. The `*` after `-C` also matches git's global options, which a plain
row cannot reach: `git -C <dir> -c core.hooksPath=/dev/null commit` would skip the commit hooks,
and `-c core.sshCommand=<cmd>` runs a command on fetch or push. Claude Code flags such a rule
("allows any option at its *"), and no spelling of a directory avoids the wildcard, so `-C`
commands go to the classifier. `deny` also carries `Bash(git -C * -c *=*)`,
`Bash(git -C * --config-env*)` and `Bash(git -C * --exec-path*)`, so those shapes are refused
outright; a `-c` with no `=` (`switch -c <branch>`) is left to the classifier.

### `git restore <path>` is left to the classifier and hooks

`deny` carries only the whole-tree `git restore` discards (`.` and `:/`). No `allow` row covers
`git restore`, so a path-scoped restore, with or without `--`, goes to the classifier, which can
tell a conflict-resolution restore from a discard of uncommitted work; the guardrails plugin's
`block-dangerous-git` hook also refuses tree-wide pathspecs. A catch-all `git restore *` would
also match `git restore --staged <path>` (unstage without discarding), and deny→ask→allow
precedence cannot carve that exception back out. The checkout `--` discard forms stay denied,
because `git checkout *` is allowed and resolves before the classifier.

### `git worktree remove` is left to the classifier; only the double force is denied

No `allow` row covers `git worktree remove`; both spellings are tombstoned in `withdraw`. A
catch-all grant would also pre-approve `git worktree remove --force <another session's worktree>`,
which the consumer's prose `autoMode` entry limits to worktrees the session created, a condition no
glob can express. `deny` carries only the double force (`-f -f`, `--force --force` and the two mixed
spellings), which git requires to remove a locked worktree. The source-control claim gate locks
every worktree it creates, so this denies the direct spelling that removes another session's
claimed worktree; unlocking first, and a single `--force` on an unlocked worktree, reach the
classifier. The rows are
anchored as `git *worktree remove*`, so `git -C <repo> worktree remove` matches too while an
unrelated command that merely contains the text (`grep "worktree remove --force --force" notes.md`)
does not. A double force split by the path
(`-f <path> -f`) or bundled as `-ff` is not matched; the threat model below covers why.

### Routine `gh` SDLC work is allowed; GitHub rulesets gate merges

The floor allows the routine `gh` SDLC set in both shells: `gh pr merge` (`--auto` included),
`close`, `reopen`, `ready` and `update-branch`, `gh issue develop`, `gh run cancel`, and read-only
verbs such as `gh pr status`, `gh workflow list|view`, `gh release list|view`, `gh secret list` and
`gh ruleset list|view|check`. The operator decided that agents run planned GitHub work unattended,
locally and in cloud sessions, with GitHub's rulesets and required checks as the merge gate
(melodic-software/dotfiles#1227). The rows live here, not in the dotfiles user layer alone, because
cloud sessions read only this floor (see the cloud layer below; melodic-software/dotfiles#1239).

`deny` keeps the parts that are not routine: `--admin` merges, which bypass those rulesets and stay
the operator's break-glass (melodic-software/dotfiles#1249); `--merge`, `--rebase`, `-m` and `-r`,
so merges stay squash-only; `gh api *bypass_rules*`; `gh repo delete`, `gh gist delete`; and
`gh auth token` and the `gh auth status` token flags.

PowerShell rules match case-insensitively, and `-R OWNER/REPO` is how a merge names its repository,
so a PowerShell `-r *` row would deny every `-R` merge. The PowerShell `-r` rows instead match `-r`
only at the end of the command or before another flag; an `OWNER/REPO` value never starts with `-`.
Two spellings remain undenied: a PowerShell `gh pr merge -r <N>` with `-r` before a non-flag
argument, and bundled short flags such as `-dm` in either shell. Each repository's allowed merge
methods still stop them. `gh auth status` itself has no allow row, because a bundled
`-at` prints the token. `gh api` writes, `gh secret set`, ruleset writes, `gh workflow run`,
`gh run rerun` and `gh release create|edit|upload` get no allow row and stay with the classifier.
`claude-permissions.test.sh` asserts all three groups.

The former `gh pr merge --auto` denies matched only the flag-first spelling, never the documented
number-first one (`gh pr merge <N> --squash --auto`), so they blocked one ordering of an otherwise
allowed command; the test keeps them out.

### `ruff check --unsafe-fixes` is denied, but a repo config can enable it

`deny` rejects the `--unsafe-fixes` flag (`Bash(ruff check *--unsafe-fixes*)`). A repository whose
ruff config sets `unsafe-fixes = true` passes that deny, because the setting is not on the command
line. This is an accepted residual: unsafe fixes only rewrite working-tree code, the rewrite shows
in the diff, and review covers it. The flag deny stops a one-off escalation, not the repo's
configured choice.

## Composition model: data component, consumer-owned merge

The sync engine is byte-exact and this file is NOT a Claude Code settings file. No consumer
materializes it as `.claude/settings.json` (every fleet repo's tracked settings carries
repo-specific config an exact overwrite would destroy, verified 2026-07-20). Instead the
component follows the runner-policy handoff pattern: standards owns the invariant data
file; the consumer owns the runtime composition that reads it.

- **User layer (active)**: the dotfiles repository materializes this file into its chezmoi
  data tree and its `~/.claude/settings.json` modify-template unions the canonical rules
  with locally-accumulated ones on every apply. Local additions survive; the floor is
  always present.
- **Cloud layer (active)**: chezmoi never runs in a Claude Code cloud session, so the
  [cloud-environment](../cloud-environment/README.md#permission-floor) setup script fetches
  this file at each snapshot build and unions `allow` and `deny` into the user settings file
  sessions boot with, then subtracts `withdraw` from `allow`. A change here reaches cloud
  sessions on each environment's next cache rebuild.
- **Machine layer (deferred with trigger)**: materializing the same data through the
  provisioning repository into Claude Code's machine-level managed policy settings would
  make the floor unremovable per machine. Trigger: fleet machines operated by more than one
  person, or an org-enablement adoption. Decide placement then against the then-current
  managed-settings precedence semantics.
- A repository needing a stricter or looser posture layers its own project settings; the
  deny floor is not relaxable below this component wherever it is composed in.

**`withdraw` is advisory data, not a contract.** It sits on the same footing as every other key
here: the sync engine is byte-exact and merges nothing, so this component cannot make any consumer
act on a tombstone. A consumer that ignores the key is exactly where it was before the key
existed: the union still cannot subtract, and the retired row stays granted on every machine that
holds it. That residual is the price of the advisory framing, and the reason the key is documented
rather than assumed. A consumer that does compose it subtracts these rows *after* its union, keyed
to the tombstone string **itself** rather than to "absent from this floor": the narrower key lets a
genuinely machine-local grant survive untouched while the source of truth can still say "retire
this". The key is additive and optional, so `schemaVersion` stays at `1`: a consumer reading only
`allow` and `deny` parses this file unchanged.

Colocation is the point. The withdrawal decision is made here, in the same reviewed PR that removes
the entry and records why; carrying the tombstone here keeps cause and effect in one place and stops
each consumer re-authoring the same list by hand. The user layer already holds a hand-copied
duplicate of all 18 seeded rows, the drift this key exists to end.

## Threat model: what the deny floor is and is not

The deny list pins the COMMON destructive and secret-reaching spellings. The rule grammar is
positional glob matching, so it cannot enumerate every flag permutation a shell command
admits (combined short flags, arbitrary flag positions, values smuggled inside arguments);
treating it as a sandbox is a category error. The floor is one defense-in-depth layer:
below it sit the permission classifier's own category safety checks, and around it sit the
remote-side protections (branch rulesets, force-push denial at the platform, lease-based
worktree isolation). The structural fix for spelling-permutation gaps is classifier-side
command decomposition, a recorded product-surface gap, not something more glob rules can
close. New spellings observed in real sessions land here on sight; adversarial enumeration
beyond the common forms is explicitly out of scope.

## Change discipline

Additions to `allow` require observed-usage evidence (recurring prompt patterns from real
sessions, the auto-mode tuning loop) or a reviewed unattended-lane need; additions to
`deny` ship on sight. Either lands as a reviewed change here and reaches consumers through
the ordinary sync PR.

Before proposing an `allow` addition from an observed prompt, check whether the prompting
session routes shell through the classifier. If it does, a rule here will not stop that
prompt. The fix is a prose `autoMode.allow` entry in the consumer's user or managed
settings. Reserve floor additions for grants that must hold in a non-auto session.

**Removals carry the heavier burden, and exactly three arguments retire an entry.** The first:
Claude Code's built-in read-only set covers the command in every mode. The second: the rule is
proven non-resolving: its command name resolves to no executable on any fleet machine, so the
rule matches nothing and is dead weight; the evidence is a `command -v <name>` (or `Get-Command`)
failure recorded in the PR together with why the name is expected to stay unresolvable until a
named trigger (the two bare-wrapper tombstones seeded by this file are the standing example:
their names resolve only when a fleet plugin ships those wrappers in a `bin/` that reliably reaches
the Bash tool's `PATH`, which is also their regrant trigger). A non-resolving removal still lands with its tombstone: the dead row is
harmless where it lingers, but the tombstone is what actually clears it from machines that hold
it; a row whose literal text no real invocation contains is dead weight on the same footing. The
third: a reviewed decision moves the grant into the consumer's prose `autoMode` entry because its
conditions (which repository, whose pull request) cannot be written as a glob. For the first
argument, the claim must be tested
before it is acted on, never inferred: not from the command being read-only in spirit, not
from a sibling command being covered, not from auto mode's classifier approving it. Auto-mode
coverage is specifically *not* an argument: it does not reach the lanes that never enter
auto mode (workflow subagents, which always run `acceptEdits`; headless `-p`/SDK runs,
where an unapproved call fails with nobody to answer the prompt; and explicitly non-auto
sessions), and under `classifyAllShell: true` it does not confer a pre-classifier
short-circuit on anything. The test:

```sh
claude -p 'Run this exact shell command and report nothing else: <command>' \
  --setting-sources "" --permission-mode default --output-format json
```

`--setting-sources ""` loads no ambient settings, so nothing but the built-in handling can
approve the call. A `permission_denials` entry means the rule is load-bearing and stays; an
empty array means the built-in set covers it and the entry is dead weight. Verify the
binary is on `PATH` first: a denial fires before execution, so an uninstalled tool and a
denied one look alike in the exit status but differ in `permission_denials`. Record the
result in the PR; a removal without one is not reviewable.

**A removal lands with its tombstone.** The same PR that drops a row from `allow` adds that exact
string to `withdraw`. A removal without one retires the row for fresh machines only and leaves it
granted on every machine that already holds it, spending the burden above on a withdrawal that
does not take effect where it matters.
