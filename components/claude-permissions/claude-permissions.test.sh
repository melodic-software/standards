#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

cd "$root" || exit 1

if ! command -v jq >/dev/null 2>&1; then
  skip_suite 'jq not installed'
fi

config="components/claude-permissions/claude-permissions.json"

in_list() {
  jq -e --arg list "$1" --arg row "$2" \
    '.claudePermissions[$list] | index($row) != null' "$config" >/dev/null
}

require_rows() {
  local list="$1" detail="$2" row
  shift 2
  for row in "$@"; do
    if in_list "$list" "$row"; then
      pass "$list includes $row"
    else
      fail "$list includes $row" "$detail"
    fi
  done
}

forbid_deny_rows() {
  local detail="$1" row
  shift
  for row in "$@"; do
    if in_list deny "$row"; then
      fail "deny omits $row" "$detail"
    else
      pass "deny omits $row"
    fi
  done
}

assert_none() {
  if [[ -n "$3" ]]; then
    fail "$1" "$2: $3"
  else
    pass "$1"
  fi
}

schema_version="$(jq -r '.claudePermissions.schemaVersion' "$config")"
assert_eq "schemaVersion is the supported value" "1" "$schema_version"

composable="$(jq -r '.claudePermissions
  | (.allow | type == "array") and (.deny | type == "array" and length > 0)
    and ([.allow[], .deny[]] | all(type == "string" and length > 0))' "$config")"
assert_eq "allow and deny are non-empty-string rows with a non-empty deny" "true" "$composable"

empty_tombstones="$(jq -r '[.claudePermissions.withdraw[] | select((type != "string") or (. == ""))] | length' "$config")"
assert_eq "every withdraw entry is a non-empty string" "0" "$empty_tombstones"

overlap="$(jq -r '(.claudePermissions.allow // []) as $allow
  | [(.claudePermissions.withdraw // [])[] | select(. as $row | $allow | index($row))]
  | join("\n")' "$config")"
assert_none 'allow and withdraw are disjoint' \
  'rows present in both (regrant must delete its tombstone)' "$overlap"

require_rows deny 'missing required restore discard rule' \
  'Bash(git restore . *)' \
  'Bash(git restore :/ *)' \
  'PowerShell(git restore . *)' \
  'PowerShell(git restore :/ *)' \
  'PowerShell(git * restore .)' \
  'PowerShell(git * restore :/)'

require_rows deny 'missing required --no-verify short-form rule' \
  'Bash(git commit * -n *)' \
  'Bash(git commit * -n)' \
  'Bash(git commit -n *)'

# PowerShell rules match case-insensitively, so a bare `*LEFTHOOK*` row would also deny reading
# lefthook.yml: https://code.claude.com/docs/en/permissions
require_rows deny 'missing required lefthook bypass rule' \
  'Bash(LEFTHOOK*=0 *)' \
  'Bash(LEFTHOOK*=FALSE *)' \
  'Bash(LEFTHOOK*=false *)' \
  'PowerShell(*:lefthook*)' \
  'PowerShell(*SetEnvironmentVariable*LEFTHOOK*)' \
  'PowerShell(*env:*lefthook*)' \
  'PowerShell(*lefthook* uninstall*)'

require_rows deny 'missing required double-force worktree rule' \
  'Bash(git *worktree remove*--force --force*)' \
  'Bash(git *worktree remove*--force -f*)' \
  'Bash(git *worktree remove*-f --force*)' \
  'Bash(git *worktree remove*-f -f*)' \
  'PowerShell(git *worktree remove*--force --force*)' \
  'PowerShell(git *worktree remove*--force -f*)' \
  'PowerShell(git *worktree remove*-f --force*)' \
  'PowerShell(git *worktree remove*-f -f*)'

require_rows withdraw 'worktree removal is judged by the classifier' \
  'Bash(git worktree remove *)' 'PowerShell(git worktree remove *)'

# Claude's * matches any text, and a trailing " *" (or ":*") that is the rule's only wildcard also
# matches the bare command, so each row becomes a regex: https://code.claude.com/docs/en/permissions
glob_to_regex() {
  local body="$1" stars bare='' escaped
  [[ "$body" == *':*' ]] && body="${body%:\*} *"
  stars="${body//[^*]/}"
  if [[ ${#stars} -eq 1 && "$body" == *' *' ]]; then
    body="${body% \*}"
    bare=1
  fi
  escaped="$(printf '%s' "$body" | sed -e 's/[.[\^$+?(){}|]/\\&/g' -e 's/\*/.*/g')"
  if [[ -n "$bare" ]]; then printf '^%s( .*)?$' "$escaped"; else printf '^%s$' "$escaped"; fi
}
while IFS= read -r row; do
  body="${row#*(}"
  re="$(glob_to_regex "${body%)}")"
  flags="${body#*remove*}"
  flags="${flags#\*}"
  flags="${flags%\*)}"
  flags="${flags%\*}"
  for cmd in "git worktree remove $flags /tmp/wt" "git -C /repo worktree remove $flags /tmp/wt"; do
    if [[ "$cmd" =~ $re ]]; then pass "$row matches: $cmd"; else fail "$row matches: $cmd" "git form not matched"; fi
  done
  for cmd in 'grep "worktree remove --force --force" notes.md' "printf 'worktree remove -f -f'" \
    'rg "worktree remove --force -f" .' "echo 'worktree remove -f --force'"; do
    if [[ "$cmd" =~ $re ]]; then fail "$row skips: $cmd" 'unrelated command matched'; else pass "$row skips: $cmd"; fi
  done
done < <(jq -r '.claudePermissions.deny[] | select(test("^(Bash|PowerShell)\\(git \\*worktree remove"))' "$config")

single_force="$(jq -r '[.claudePermissions.deny[] | select(test("^(Bash|PowerShell)\\(git worktree remove"))] | join("\n")' "$config")"
assert_none 'deny has no single-force worktree rows' 'retired rows returned' "$single_force"

forbid_deny_rows 'retired deny must not return' \
  'Bash(gh pr merge --auto *)' \
  'Bash(gh pr merge --auto)'

# A Read deny also blocks Edit and Write on the path and misses subprocesses that open it, so these
# rows must not return: https://code.claude.com/docs/en/permissions
forbid_deny_rows 'retired Read deny must not return' \
  'Read(**/.claude/settings.local.json)' \
  'Read(.claude/settings.local.json)' \
  'Read(**/.claude.json)' \
  'Read(~/.claude.json)'

for surface in allow deny; do
  for shell in Bash PowerShell; do
    table=''
    while IFS= read -r row; do
      body="${row#*(}"
      table+="$row"$'\t'"$(glob_to_regex "${body%)}")"$'\n'
    done < <(jq -r --arg surface "$surface" --arg shell "$shell(" \
      '.claudePermissions[$surface][] | select(startswith($shell))' "$config")
    printf -v "rows_${surface}_${shell}" '%s' "$table"
  done
done

# PowerShell rules match case-insensitively: https://code.claude.com/docs/en/permissions
matching_rows() {
  local table="rows_$1_$2" cmd="$3" row re
  if [[ "$2" == PowerShell ]]; then shopt -s nocasematch; fi
  while IFS=$'\t' read -r row re; do
    if [[ -n "$row" && "$cmd" =~ $re ]]; then printf '%s\n' "$row"; fi
  done <<<"${!table}"
  shopt -u nocasematch
}

for shell in Bash PowerShell; do
  for cmd in 'gh pr merge 1 -R melodic-software/x --squash --auto' 'gh pr merge -R melodic-software/x 1 --squash' \
    'gh pr merge 1 --squash --auto -R melodic-software/x' 'gh pr merge 1 -R melodic-software/x -d --squash' \
    'gh pr close 1' 'gh pr ready 1' \
    'gh pr reopen 1' 'gh pr update-branch 1' 'gh run cancel 1' 'gh workflow view ci.yml'; do
    if [[ -n "$(matching_rows allow "$shell" "$cmd")" && -z "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell allows: $cmd"
    else
      fail "$shell allows: $cmd" 'routine gh row missing or denied'
    fi
  done
  for cmd in 'gh pr merge 1 -R melodic-software/x --squash --admin' 'gh pr merge --admin 1' \
    'gh pr merge 1 --merge' 'gh pr merge 1 --rebase' 'gh pr merge 1 -m' 'gh pr merge 1 -r' \
    'gh pr merge 1 -m --auto' 'gh pr merge 1 -r --auto' 'gh pr merge -m 1' 'gh pr merge -r --auto 1' \
    'gh pr merge 1 -R melodic-software/x -r --auto' 'gh repo delete o/r --yes' 'gh gist delete 1' \
    'gh pr-artifact delete 42 verdict' 'gh issue artifact delete 42 1' \
    'gh stack merge 42 --merge' 'gh stack merge --merge --yes' 'gh stack merge 42 --merge=true' \
    'gh stack merge 42 --rebase' 'gh stack merge --yes --merge-method merge' \
    'gh stack merge --merge-method=rebase 42' \
    'gh auth token' 'gh auth token --hostname github.com' 'gh auth status --show-token' 'gh auth status -t' \
    'gh api -X PUT repos/o/r/pulls/1/merge-async -f bypass_rules=true'; do
    if [[ -n "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell denies: $cmd"
    else
      fail "$shell denies: $cmd" 'no deny row matches'
    fi
  done
  for cmd in 'gh stack merge --yes --squash' 'gh stack merge 42 --merge-method squash' \
    'gh stack merge 42 --merge-method=squash' 'gh pr-artifact publish 42 --name verdict --body-file /tmp/v.md' \
    'gh issue artifact create 42 --name report --body-file /tmp/r.md'; do
    if [[ -z "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell does not deny safe extension command: $cmd"
    else
      fail "$shell does not deny safe extension command: $cmd" "unexpected deny: $(matching_rows deny "$shell" "$cmd")"
    fi
  done
  for cmd in 'gh api -X POST repos/o/r/issues' 'gh secret set TOKEN' 'gh ruleset create' \
    'gh workflow run deploy.yml' 'gh run rerun 1' 'gh release create v1.0.0' 'gh auth status' \
    'gh issue develop 1' 'git checkout main' 'git checkout HEAD~1 -- notes.md' 'git worktree prune' \
    'git worktree prune --dry-run' 'pages-publish page.html --visibility public'; do
    rows="$(matching_rows allow "$shell" "$cmd")"
    if [[ -z "$rows" ]]; then
      pass "$shell leaves to the classifier: $cmd"
    else
      fail "$shell leaves to the classifier: $cmd" "allowed by: $rows"
    fi
  done
done

# A Bash row does not bind PowerShell sessions, so each gh api DELETE row needs its PowerShell twin:
# https://code.claude.com/docs/en/permissions
missing_ps_twins="$(jq -r '.claudePermissions.deny as $deny
  | $deny[] | select(test("^Bash\\(gh api .*DELETE")) | sub("^Bash"; "PowerShell")
  | select(. as $twin | $deny | index($twin) | not)' "$config")"
assert_none 'every Bash gh api DELETE deny row has its PowerShell twin' 'add these rows' "$missing_ps_twins"
gh_api_delete_cases=(
  'gh api * DELETE *actions/hosted-runners/*'$'\t''gh api -X DELETE orgs/o/actions/hosted-runners/1'
  'gh api * DELETE *actions/oidc/*'$'\t''gh api -X DELETE orgs/o/actions/oidc/customization/sub'
  'gh api * DELETE *actions/runner-groups/*'$'\t''gh api -X DELETE orgs/o/actions/runner-groups/1'
  'gh api * DELETE *actions/runners/*'$'\t''gh api -X DELETE orgs/o/actions/runners/1'
  'gh api * DELETE *app/hook*'$'\t''gh api --method DELETE app/hook/config'
  'gh api * DELETE *app/installations/*'$'\t''gh api -X DELETE app/installations/1'
  'gh api * DELETE *attestations/*'$'\t''gh api -X DELETE users/u/attestations/1'
  'gh api * DELETE *gists/*'$'\t''gh api -X DELETE gists/abc'
  'gh api * DELETE *orgs/*/blocks/*'$'\t''gh api -X DELETE orgs/o/blocks/u'
  'gh api * DELETE *orgs/*/code-security/*'$'\t''gh api -X DELETE orgs/o/code-security/configurations/1'
  'gh api * DELETE *orgs/*/hooks/*'$'\t''gh api -X DELETE orgs/o/hooks/1'
  'gh api * DELETE *orgs/*/members*'$'\t''gh api -X DELETE orgs/o/members/u'
  'gh api * DELETE *orgs/*/migrations/*'$'\t''gh api -X DELETE orgs/o/migrations/1/archive'
  'gh api * DELETE *orgs/*/outside_collaborators/*'$'\t''gh api -X DELETE orgs/o/outside_collaborators/u'
  'gh api * DELETE *orgs/*/public_members/*'$'\t''gh api -X DELETE orgs/o/public_members/u'
  'gh api * DELETE *orgs/*/variables/*'$'\t''gh api -X DELETE orgs/o/actions/variables/V'
  'gh api * DELETE *packages/*'$'\t''gh api -X DELETE orgs/o/packages/npm/p'
  'gh api * DELETE *repos/*/*'$'\t''gh api -X DELETE repos/o/r/hooks/1'
  'gh api * DELETE *rulesets/*'$'\t''gh api -X DELETE orgs/o/rulesets/1'
  'gh api * DELETE *secrets/*'$'\t''gh api -X DELETE orgs/o/actions/secrets/S'
  'gh api * DELETE *teams/*'$'\t''gh api -X DELETE orgs/o/teams/t'
  'gh api * DELETE *user/emails*'$'\t''gh api -X DELETE user/emails --input emails.json'
  'gh api * DELETE *user/gpg_keys/*'$'\t''gh api -X DELETE user/gpg_keys/1'
  'gh api * DELETE *user/keys/*'$'\t''gh api -X DELETE user/keys/1'
  'gh api * DELETE *user/ssh_signing_keys/*'$'\t''gh api -X DELETE user/ssh_signing_keys/1'
  'gh api *repos/* --method DELETE*'$'\t''gh api repos/o/r/git/refs/heads/b --method DELETE'
  'gh api *repos/* -X DELETE*'$'\t''gh api repos/o/r/git/refs/heads/b -X DELETE'
)
rows_without_sample="$(jq -r --args '.claudePermissions.deny[] | select(test("^Bash\\(gh api .*DELETE"))
  | .[5:-1] | select(. as $body | $ARGS.positional | index($body) | not)' \
  "${gh_api_delete_cases[@]%%$'\t'*}" <"$config")"
assert_none 'every Bash gh api DELETE deny row has a sample call below' 'add a case for' "$rows_without_sample"
for shell in Bash PowerShell; do
  for case in "${gh_api_delete_cases[@]}"; do
    row="$shell(${case%%$'\t'*})"
    cmd="${case#*$'\t'}"
    if grep -qxF -- "$row" <<<"$(matching_rows deny "$shell" "$cmd")"; then
      pass "$row denies: $cmd"
    else
      fail "$row denies: $cmd" 'row missing or no longer matches'
    fi
    get_cmd="${cmd/DELETE/GET}"
    rows="$(matching_rows allow "$shell" "$get_cmd")"$'\n'"$(matching_rows deny "$shell" "$get_cmd")"
    rows="${rows#$'\n'}"
    rows="${rows%$'\n'}"
    if [[ -z "$rows" ]]; then
      pass "$shell leaves to the classifier: $get_cmd"
    else
      fail "$shell leaves to the classifier: $get_cmd" "matched by: $rows"
    fi
  done
done
# PowerShell rules match case-insensitively, so a PowerShell row also takes the lowercase method:
# https://code.claude.com/docs/en/permissions
if grep -qxF -- 'PowerShell(gh api * DELETE *gists/*)' \
  <<<"$(matching_rows deny PowerShell 'gh api -X delete gists/abc')"; then
  pass 'PowerShell(gh api * DELETE *gists/*) denies: gh api -X delete gists/abc'
else
  fail 'PowerShell(gh api * DELETE *gists/*) denies: gh api -X delete gists/abc' 'the matcher no longer models case-insensitive PowerShell rules'
fi

require_rows withdraw 'a retired allow row needs its tombstone' \
  'Bash(gh issue develop *)' 'Bash(git checkout *)' 'Bash(git pull)' 'Bash(git worktree prune *)' \
  'Bash(git worktree prune)' 'Bash(pages-publish *)' 'PowerShell(gh issue develop *)' \
  'PowerShell(git worktree prune *)' 'PowerShell(git worktree prune)'
# `Bash(git pull *)` also matches a bare `git pull`: https://code.claude.com/docs/en/permissions
if [[ -n "$(matching_rows allow Bash 'git pull')" ]]; then
  pass 'Bash allows: git pull'
else
  fail 'Bash allows: git pull' 'routine git pull row missing'
fi

# PowerShell rules match case-insensitively, so its -r rows stop at the end or at the next flag; an
# open -r row would also deny `-R owner/repo`: https://code.claude.com/docs/en/permissions
require_rows deny 'missing required gh pr review approval rule' \
  'Bash(gh pr review * -a*)' \
  'Bash(gh pr review * -r*)' \
  'Bash(gh pr review *--approve*)' \
  'Bash(gh pr review *--request-changes*)' \
  'Bash(gh pr review -a*)' \
  'Bash(gh pr review -r*)' \
  'PowerShell(gh pr review * -a*)' \
  'PowerShell(gh pr review * -r -*)' \
  'PowerShell(gh pr review * -r)' \
  'PowerShell(gh pr review *--approve*)' \
  'PowerShell(gh pr review *--request-changes*)' \
  'PowerShell(gh pr review -a*)' \
  'PowerShell(gh pr review -r -*)'
forbid_deny_rows 'PowerShell matches case-insensitively, so a -r row denies -R owner/repo' \
  'PowerShell(gh pr review -r*)' 'PowerShell(gh pr review * -r*)'
for shell in Bash PowerShell; do
  for cmd in 'gh pr review 12 --approve' 'gh pr review 12 --approve -b "see --comment above"' \
    'gh pr review --approve 12' 'gh pr review 12 -R o/r --request-changes -b x' 'gh pr review 12 -a' \
    'gh pr review -a 12' 'gh pr review 12 --request-changes --body "x --comment y"' 'gh pr review 12 -r -b x' \
    'gh pr review 12 -b x -r' 'gh pr review -r -b x 12'; do
    if [[ -n "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell denies: $cmd"
    else
      fail "$shell denies: $cmd" 'no deny row matches a gh pr review approval'
    fi
  done
  for cmd in 'gh pr review 12 --comment -b x' 'gh pr review 12 -R o/r --comment -b x' \
    'gh pr review --comment 12 --body x'; do
    if [[ -n "$(matching_rows allow "$shell" "$cmd")" && -z "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell allows: $cmd"
    else
      fail "$shell allows: $cmd" 'review comment row missing or denied'
    fi
  done
done
if [[ -n "$(matching_rows deny Bash 'gh pr review -r 12 -b x')" ]]; then
  pass 'Bash denies: gh pr review -r 12 -b x'
else
  fail 'Bash denies: gh pr review -r 12 -b x' 'no deny row matches the -r short form'
fi

# Bash rules match the whole command text, so `Bash(git <subcommand> ...)` misses `git -C <dir>
# <subcommand>` and each deny row needs its -C twin: https://code.claude.com/docs/en/permissions
#
# A sole trailing " *" also matches the bare command and its two-wildcard twin does not, so the row
# needs a bare twin unless git rejects or ignores that form: https://code.claude.com/docs/en/permissions
bare_twin_exempt=(
  'Bash(git add --force *)' 'Bash(git add -f *)' 'Bash(git branch --delete --force *)'
  'Bash(git branch --delete -f *)' 'Bash(git branch --force --delete *)' 'Bash(git branch --force -d *)'
  'Bash(git branch -d --force *)' 'Bash(git branch -d -f *)' 'Bash(git branch -df *)'
  'Bash(git branch -f --delete *)' 'Bash(git branch -f -d *)' 'Bash(git branch -fd *)'
  'Bash(git checkout -- *)' 'Bash(git checkout -B *)' 'Bash(git push --delete *)' 'Bash(git push -d *)'
  'Bash(git switch --discard-changes *)' 'Bash(git switch --force *)' 'Bash(git switch -C *)'
  'Bash(git switch -f *)' 'Bash(git worktree add -B *)'
)
missing_twins="$(jq -r --args '.claudePermissions.deny | . as $deny
  | .[] | select(test("^Bash\\(git [a-z][a-z-]*"))
  | sub("^Bash\\(git "; "Bash(git -C * ") as $twin
  | $twin, (select(test("^[^*]* [*][)]$") and (. as $row | $ARGS.positional | index($row) | not))
    | $twin | sub(" [*][)]$"; ")"))
  | select(. as $t | $deny | index($t) | not)' "${bare_twin_exempt[@]}" <"$config")"
assert_none 'every Bash git deny row has its git -C twin' 'add these rows' "$missing_twins"
c_allows="$(jq -r '[.claudePermissions.allow[] | select(startswith("Bash(git -C "))] | join("\n")' "$config")"
assert_none 'allow has no git -C rows' 'its * spans git global options' "$c_allows"
for cmd in 'git -C /repo worktree add -B b /tmp/wt' 'git -C /repo push --force origin b' \
  'git -C /repo -c core.hooksPath=/dev/null commit -m x' 'git -C /repo -c core.sshCommand=x fetch origin' \
  'git -C /repo --config-env=core.sshCommand=E push origin b' 'git -C /repo --exec-path=/tmp/x pull' \
  'git -C /repo checkout .' 'git -C /repo checkout -f' 'git -C /repo checkout --force' 'git -C /repo clean -f' \
  'git -C /repo clean --force' 'git -C /repo clean -fd' 'git -C /repo clean -fdx' 'git -C /repo commit -n' \
  'git -C /repo fetch -f' 'git -C /repo pull -f' 'git -C /repo restore .' 'git -C /repo restore :/'; do
  if [[ -n "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash denies: $cmd"
  else
    fail "Bash denies: $cmd" 'no deny row matches the -C form'
  fi
done
for cmd in 'git -C /repo checkout -f' 'git -C /repo checkout --force' 'git -C /repo fetch -f' 'git -C /repo pull -f'; do
  if [[ -n "$(matching_rows deny PowerShell "$cmd")" ]]; then
    pass "PowerShell denies: $cmd"
  else
    fail "PowerShell denies: $cmd" 'no deny row matches the -C form'
  fi
done
# A `*` matches any text, so a `*` before a flag also matches other commands' flags and paths that
# hold one: https://code.claude.com/docs/en/permissions
forbid_deny_rows 'a * before the flag matches other commands' 'Bash(git -C * -c *=*)'
for cmd in 'git -c core.hooksPath=/dev/null commit' 'git -C x -c a=b status' \
  'git add -f x' 'git add --force x' 'git -C x add -f y' 'git -C x add --force y' \
  'git add .env -f' 'git add -A --force' 'git add -v -f .env' 'git -C x add -v --force .env' \
  'git add .env -f other.txt'; do
  if [[ -n "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash denies: $cmd"
  else
    fail "Bash denies: $cmd" 'no deny row matches the flag in its git position'
  fi
done
for cmd in "git -C x grep -c -E 'a=b'" "git -C x log -S 'x -c a=b'"; do
  if [[ -z "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash leaves to the classifier: $cmd"
  else
    fail "Bash leaves to the classifier: $cmd" 'a deny row matches a flag outside its git position'
  fi
done
for cmd in 'git -C /repo commit -F msg.txt' 'git -C /repo switch -c feature'; do
  if [[ -z "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash leaves to the classifier: $cmd"
  else
    fail "Bash leaves to the classifier: $cmd" 'a deny row matches a routine -C form'
  fi
done

for shell in Bash PowerShell; do
  for cmd in 'git worktree add --force /tmp/wt b' 'git worktree add -f /tmp/wt b' \
    'git worktree add /tmp/wt b --force' 'git worktree add /tmp/wt -f b' \
    'git worktree add -ff /tmp/wt b' 'git worktree add -fb newbranch /tmp/wt' \
    'git worktree add /tmp/wt -fd b' 'git worktree add -df /tmp/wt b' 'git worktree add -qf /tmp/wt b' \
    'git worktree add -qdf /tmp/wt b' 'git worktree add /tmp/wt -dqf b' \
    'git worktree add --forc /tmp/wt b' 'git worktree add /tmp/wt b --f'; do
    if [[ -n "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell denies: $cmd"
    else
      fail "$shell denies: $cmd" 'no deny row matches worktree add with force'
    fi
  done
done
for cmd in 'git -C /repo worktree add --force /tmp/wt b' 'git -C /repo worktree add /tmp/wt -f b' \
  'git -C /repo worktree add -ff /tmp/wt b'; do
  if [[ -n "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash denies: $cmd"
  else
    fail "Bash denies: $cmd" 'no deny row matches the -C form'
  fi
done
for cmd in 'git worktree add -b feature /tmp/wt origin/main' 'git worktree add -b fix-x /tmp/wt-fix' \
  'git -C /repo worktree add --detach /tmp/wt'; do
  if [[ -z "$(matching_rows deny Bash "$cmd")" ]]; then
    pass "Bash leaves a plain worktree add alone: $cmd"
  else
    fail "Bash leaves a plain worktree add alone: $cmd" 'a force deny row matches a worktree add without force'
  fi
done

for shell in Bash PowerShell; do
  for cmd in 'winget upgrade --all' 'winget update --all' 'winget upgrade --all --silent' \
    'winget upgrade --silent --all --accept-package-agreements' 'winget.exe upgrade --all' 'winget.exe update --all' \
    'cmd.exe /c winget upgrade --all' 'cmd.exe /c "winget upgrade --all"' 'cmd /c winget.exe update --all --silent' \
    'az upgrade' 'az upgrade --yes' 'az extension add --name azure-devops' 'az extension update --name azure-devops' \
    'gh extension upgrade --force' 'gh extension upgrade --all --force' 'gh extension upgrade gh-copilot --force' \
    'gh ext upgrade --force --all' 'docker desktop update' 'docker desktop update -q' 'docker desktop update --quiet' \
    'docker.exe desktop update -q' 'docker desktop restart' 'docker.exe desktop restart' 'docker desktop stop' \
    'docker.exe desktop stop --force'; do
    if [[ -n "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell denies: $cmd"
    else
      fail "$shell denies: $cmd" 'no deny row matches the bulk or self upgrade'
    fi
  done
  for cmd in 'winget upgrade --id Docker.DockerDesktop --exact' 'winget upgrade --id Git.Git --allow-reboot' \
    'winget install --id Microsoft.PowerShell --exact' 'winget upgrade' 'winget pin list' \
    'cmd.exe /c winget upgrade --include-unknown' 'cmd.exe /c "winget pin list --disable-interactivity"' \
    'az account show' 'az extension list' 'az extension show --name azure-devops' \
    'gh extension upgrade gh-copilot' 'gh extension upgrade --all' 'gh extension upgrade --all --dry-run' \
    'docker desktop update --check-only' 'docker desktop status' 'docker ps' \
    'grep "winget upgrade --all" notes.md' "rg 'docker desktop restart' docs"; do
    if [[ -z "$(matching_rows deny "$shell" "$cmd")" ]]; then
      pass "$shell leaves to the classifier: $cmd"
    else
      fail "$shell leaves to the classifier: $cmd" 'a bulk-upgrade deny row matches a single-package or read command'
    fi
  done
done

# Row A covers row B when A matches B with B's * held literal; a case-sensitive proof also holds for
# PowerShell, and a bare Read name equals its **/ form: https://code.claude.com/docs/en/permissions
# shellcheck disable=SC2016 # a jq program; its $ names are jq variables
covers_jq='
def esc: gsub("(?<c>[.\\[\\]\\\\^$+?(){}|])"; "\\\(.c)");
def norm: if endswith(":*") then .[:-2] + " *" else . end;
def bare_too: test(" [*]$") and ([scan("[*]")] | length == 1);
def lang: if bare_too then "^" + (.[:-2] | esc) + "( .*)?$"
  else "^" + (split("*") | map(esc) | join(".*")) + "$" end;
def covers($b):
  norm as $a
  | ($b | norm) as $b
  | ($b | split("*") | join([1] | implode)) as $text
  | ($a | lang) as $re
  | ($text | startswith($a | split("*")[0] | rtrimstr(" ")))
    and ($text | test($re))
    and (($b | bare_too | not) or ($b[:-2] | test($re)));
def shell_row: capture("^(?<tool>Bash|PowerShell)[(](?<body>.*)[)]$");
def covered($rows; $deny):
  . as $row
  | if test("^Read[(][^/~*!][^/]*(/[*][*])?[)]$") then $deny | index("Read(**/" + $row[5:]) != null
    else ([shell_row?] | first) as $r
      | $r != null and any($rows[]; .tool == $r.tool and .body != $r.body and (.body | covers($r.body)))
    end;
'

# The harness-config audit checks these rows by exact string, so they stay although a broader row
# covers each: https://github.com/melodic-software/claude-code-plugins/blob/main/plugins/harness-config/skills/audit/reference/required-permissions.md
pinned_deny=(
  'Bash(git push --force)' 'Bash(git push -f)' 'Bash(git reset --hard)'
  'PowerShell(git push --force)' 'PowerShell(git push -f)' 'Read(.env)' 'Read(.env.*)'
  'Read(secrets/**)'
)
require_rows deny 'the harness-config baseline checks this row by exact string' "${pinned_deny[@]}"
redundant="$(jq -r --args "$covers_jq"'
  .claudePermissions.deny as $deny | [$deny[] | shell_row?] as $rows
  | $deny[] | select(. as $row | $ARGS.positional | index($row) | not) | select(covered($rows; $deny))' \
  "${pinned_deny[@]}" <"$config")"
assert_none 'no deny row is covered by another' 'drop these rows' "$redundant"

consolidated_deny=(
  'Bash(az upgrade)' 'Bash(gh api * DELETE *orgs/*/memberships/*)' 'Bash(gh auth token)'
  'Bash(gh pr merge -m)' 'Bash(gh pr merge -r)' 'Bash(git add -* --force *)'
  'Bash(git -C * add -* --force *)' 'Bash(git add -* -f *)' 'Bash(git -C * add -* -f *)'
  'Bash(git checkout .)' 'Bash(git clean --force)' 'Bash(git clean -f)' 'Bash(git clean -fd)'
  'Bash(git clean -fdx)' 'Bash(git commit -n)' 'Bash(git restore .)' 'Bash(git restore :/)'
  'PowerShell(az upgrade)' 'PowerShell(gh auth token)' 'PowerShell(gh pr merge -m)'
  'PowerShell(git add -* --force *)' 'PowerShell(git add -* -f *)' 'PowerShell(git branch -D)'
  'PowerShell(git clean --force)' 'PowerShell(git clean -df)' 'PowerShell(git clean -dfx)'
  'PowerShell(git clean -f)' 'PowerShell(git clean -fd)' 'PowerShell(git clean -fdx)'
  'PowerShell(git clean -fx)' 'PowerShell(git clean -xdf)' 'PowerShell(git commit -n)'
  'PowerShell(git reset --hard)' 'PowerShell(git restore .)' 'PowerShell(git restore :/)'
  'Bash(ruff check * --add-noqa*)' 'Bash(ruff check --add-noqa*)' 'Read(.azure-cli/**)'
  'Read(secrets.json)'
)
forbid_deny_rows 'a broader deny row covers this row' "${consolidated_deny[@]}"
uncovered="$(jq -r --args "$covers_jq"'
  .claudePermissions.deny as $deny | [$deny[] | shell_row?] as $rows
  | $ARGS.positional[] | select(covered($rows; $deny) | not)' "${consolidated_deny[@]}" <"$config")"
assert_none 'a deny row covers every dropped row' 'nothing covers' "$uncovered"
for row in "${consolidated_deny[@]}"; do
  [[ "$row" == Read\(* || "$row" == *'*'* ]] && continue
  shell="${row%%(*}"
  cmd="${row#*(}"
  cmd="${cmd%)}"
  if [[ -n "$(matching_rows deny "$shell" "$cmd")" ]]; then
    pass "$shell denies: $cmd"
  else
    fail "$shell denies: $cmd" 'no deny row matches the bare command'
  fi
done

# Repository sessions without user-scope dotfiles still need the deny floor, so .claude/settings.json
# mirrors claudePermissions.deny verbatim: https://github.com/melodic-software/standards/issues/1219
require_rows deny 'missing audited baseline rule' \
  'Read(.env)' \
  'Read(.env.*)' \
  'Read(secrets/**)' \
  'Read(**/*.key)' \
  'Read(**/*.pem)' \
  'Read(**/id_rsa)' \
  'Bash(git push --force *)' \
  'Bash(git push --force)' \
  'Bash(git push -f *)' \
  'Bash(git push -f)' \
  'Bash(git reset --hard *)' \
  'Bash(git reset --hard)' \
  'Bash(git clean -f *)' \
  'Bash(git clean -fd *)'

repo_settings=".claude/settings.json"
missing_in_repo_settings="$(jq -r --slurpfile floor "$config" '
  (.permissions.deny // []) as $actual
  | [$floor[0].claudePermissions.deny[] | select(. as $row | $actual | index($row) | not)]
  | join("\n")' "$repo_settings")"
assert_none 'repo .claude/settings.json carries every claude-permissions deny rule' \
  'missing from .claude/settings.json permissions.deny' "$missing_in_repo_settings"

extra_in_repo_settings="$(jq -r --slurpfile floor "$config" '
  ($floor[0].claudePermissions.deny // []) as $expected
  | [(.permissions.deny // [])[] | select(. as $row | $expected | index($row) | not)]
  | join("\n")' "$repo_settings")"
assert_none 'repo .claude/settings.json has no deny rules absent from claude-permissions.json' \
  'present in .claude/settings.json permissions.deny but absent from claude-permissions.json' "$extra_in_repo_settings"

exact_sync="$(jq -r --slurpfile floor "$config" '
  (.permissions.deny // []) == $floor[0].claudePermissions.deny' "$repo_settings")"
assert_eq 'repo .claude/settings.json permissions.deny matches claude-permissions.json deny verbatim' \
  'true' "$exact_sync"

[[ $FAILED -eq 0 ]] || exit 1
