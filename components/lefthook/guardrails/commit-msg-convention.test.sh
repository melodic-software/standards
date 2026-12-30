#!/usr/bin/env bash
set -uo pipefail
unset GIT_EDITOR

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/commit-msg-convention.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"

# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"
isolate_git
pick_posix_sh

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name t
  git -C "$REPO" config user.email t@example.invalid
  if [[ -n "${1:-}" ]]; then
    mkdir -p "$REPO/docs/conventions"
    printf '%s\n' "$1" >"$REPO/docs/conventions/source-control.yaml"
    git -C "$REPO" add docs/conventions/source-control.yaml
  fi
  return 0
}
folder() {
  mkdir -p "$1/docs/conventions/source-control"
  printf '%s\n' "$2" >"$1/docs/conventions/source-control/commit-convention.yml"
  git -C "$1" add docs/conventions/source-control/commit-convention.yml
}
automation() {
  printf '%s\n' "$1" >"$REPO/automation.json"
  git -C "$REPO" add automation.json
}

msg() {
  local repo="$1" text="$2" script="${3:-$CHECK}"
  printf '%s\n' "$text" >"$WORK/msg"
  (cd "$repo" && "$SH" "$script" "$WORK/msg") >/dev/null 2>&1
  echo $?
}

refusal() {
  local repo="$1" script="${2:-$CHECK}" err
  printf 'junk subject\n' >"$WORK/msg"
  err="$(cd "$repo" && "$SH" "$script" "$WORK/msg" 2>&1 >/dev/null)"
  printf '%s' "$err"
}

TICKET=$'subject_pattern: \047^[A-Z]+-[0-9]+: .+\047'
CC='subject_pattern: Conventional Commits'
PCRE=$'subject_pattern: \047^(?:feat|fix): .+\047'

new_repo ""
expect "no repository pattern: a subject the organization convention allows passes" 0 "$(msg "$REPO" "security: rotate the key")"
expect "no repository pattern: another subject fails" 1 "$(msg "$REPO" "whatever subject")"
err="$(refusal "$REPO")"
expect "the failure names the organization convention file" yes \
  "$(says "$err" 'subject_pattern in components/commit-convention/commit-convention.yml of melodic-software/standards')"
own_pattern_fix='set subject_pattern in docs/conventions/source-control.yaml through a pull request'
expect "the failure says how a repository sets its own pattern" yes "$(says "$err" "$own_pattern_fix")"
expect "the failure says what does not count as a fix" yes "$(says "$err" 'Not a fix: loosening a pattern')"
set_own_pattern() {
  mkdir -p "$1/docs/conventions"
  printf '%s\n' "subject_pattern: '^whatever .+'" >"$1/docs/conventions/source-control.yaml"
  git -C "$1" add docs/conventions/source-control.yaml
}
set_own_pattern "$REPO"
expect "that fix clears the failure" 0 "$(msg "$REPO" "whatever subject")"
expect "a repository with its own pattern is not told to set one" no "$(says "$(refusal "$REPO")" "$own_pattern_fix")"

new_repo ""
folder "$REPO" "$TICKET"
err="$(refusal "$REPO")"
expect "a folder-form file of the repository's own: the failure sends the change to that file" yes \
  "$(says "$err" 'change it in docs/conventions/source-control/commit-convention.yml through a pull request')"
expect "a folder-form file of the repository's own: no second place is offered" no "$(says "$err" "$own_pattern_fix")"
new_repo "pr_title_pattern: '^[A-Z]+-[0-9]+: .+'"
expect "a repository file without subject_pattern still gets the organization convention" 1 "$(msg "$REPO" "ABC-1: whatever")"
title_pattern() { sh "$HERE/resolve-convention-pattern.sh" "$REPO" pr_title_pattern; }
expect "that file's pr_title_pattern still wins" '^[A-Z]+-[0-9]+: .+' "$(title_pattern)"
new_repo "subject_pattern: '^[A-Z]+-[0-9]+: .+'"
expect "the organization pr_title_pattern defers to the repository's subject_pattern" '^[A-Z]+-[0-9]+: .+' "$(title_pattern)"
new_repo "$PCRE"
expect "a PCRE-only pattern is not enforced" 0 "$(msg "$REPO" "whatever subject")"
new_repo ""
mkdir -p "$REPO/.claude"
printf '%s\n' $'## subject_pattern\n^[A-Z]+-[0-9]+: .+' >"$REPO/.claude/source-control.md"
git -C "$REPO" add .claude/source-control.md
expect "a tracked .claude/source-control.md pattern is not enforced" 0 "$(msg "$REPO" "feat: add thing")"

new_repo "$TICKET"
expect "ticket pattern: a matching subject passes" 0 "$(msg "$REPO" $'ABC-123: do the thing\n\nBody.')"
expect "ticket pattern: another subject fails" 1 "$(msg "$REPO" $'junk subject\n\nBody.')"
expect "comment lines before the subject are skipped" 0 "$(msg "$REPO" $'# template comment\nABC-9: real subject')"
expect "fixup! passes (autosquash)" 0 "$(msg "$REPO" "fixup! anything at all")"
expect "squash! passes (autosquash)" 0 "$(msg "$REPO" "squash! anything")"
expect "amend! passes (autosquash)" 0 "$(msg "$REPO" "amend! anything")"
expect "an empty message is git's to refuse" 0 "$(msg "$REPO" "")"
noedit() { GIT_EDITOR=: msg "$@"; }
expect "no editor: a # subject is the subject" 1 "$(noedit "$REPO" "#123 fix thing")"
expect "no editor: a # subject is the subject even with a body" 1 "$(noedit "$REPO" $'#123 fix thing\n\nABC-1: body')"
git -C "$REPO" config commit.cleanup strip
expect "commit.cleanup=strip: # lines are comments though no editor ran" 0 "$(noedit "$REPO" $'#123 note\nABC-9: real subject')"
git -C "$REPO" config commit.cleanup verbatim
expect "commit.cleanup=verbatim: a # line is the subject though an editor ran" 1 "$(msg "$REPO" $'#123 note\nABC-9: real subject')"
git -C "$REPO" config --unset commit.cleanup
git -C "$REPO" config commit.cleanup strip
git -C "$REPO" config core.commentChar ' '
expect "core.commentChar: a line that starts with the configured space is skipped" 0 "$(msg "$REPO" $' junk comment\nABC-1: subject')"
git -C "$REPO" config --unset commit.cleanup
git -C "$REPO" config core.commentChar ';'
expect "core.commentChar lines are skipped" 0 "$(msg "$REPO" $'; junk comment\nABC-1: subject')"
expect "core.commentChar: a # line is the subject" 1 "$(msg "$REPO" $'# not a comment now\nABC-1: subject')"

new_repo ""
folder "$REPO" "$CC"
expect "Conventional Commits keyword: feat: passes" 0 "$(msg "$REPO" "feat: add thing")"
expect "Conventional Commits keyword: a plain subject fails" 1 "$(msg "$REPO" "junk subject")"
expect "Conventional Commits keyword: a git-written Merge subject passes" 0 "$(msg "$REPO" "Merge branch 'x'")"
expect "Conventional Commits keyword: a git-written Revert subject passes" 0 "$(msg "$REPO" 'Revert "feat: y"')"
expect "Conventional Commits keyword: a git-written Reapply subject passes" 0 "$(msg "$REPO" 'Reapply "feat: y"')"
expect "Conventional Commits keyword: Reapply without a quote still fails" 1 "$(msg "$REPO" "Reapply the thing")"
expect "Conventional Commits keyword: update stuff still fails" 1 "$(msg "$REPO" "update stuff")"
expect "Conventional Commits keyword: Merging without the git form still fails" 1 "$(msg "$REPO" "Mergers and acquisitions")"
expect "Conventional Commits keyword: Revert without a quote still fails" 1 "$(msg "$REPO" "Revert the thing")"
err="$(refusal "$REPO")"
expect "the failure names the subject and how to fix it, never a skip" "yes|no" \
  "$(says "$err" 'subject: junk subject')|$(grep -qi 'no-verify' <<<"$err" && echo yes || echo no)"
expect "the failure names the folder-form file that holds the pattern" yes \
  "$(says "$err" 'subject_pattern in docs/conventions/source-control/commit-convention.yml')"

new_repo "subject_pattern: '^(feat|fix): .+'"
folder "$REPO" "$TICKET"
expect "team yaml pattern: a matching subject passes" 0 "$(msg "$REPO" "feat: add thing")"
expect "team yaml pattern: the folder-form shape now fails" 1 "$(msg "$REPO" "ABC-1: folder shape")"
err="$(refusal "$REPO")"
expect "the failure names the team yaml as the pattern's file" yes \
  "$(says "$err" 'subject_pattern in docs/conventions/source-control.yaml')"

personal() {
  git -C "$1" config core.excludesFile "$WORK/no-global-excludes"
  mkdir -p "$1/docs/conventions"
  printf '%s\n' "subject_pattern: '^[A-Z]+-[0-9]+: .+'" >"$1/docs/conventions/source-control.local.yaml"
  printf '%s\n' 'docs/conventions/**/*.local.*' >"$1/.gitignore"
}
new_repo ""
personal "$REPO"
expect "personal pattern under the organization convention: a subject only it allows fails" 1 "$(msg "$REPO" "ABC-1: fine")"
rm "$REPO/.gitignore"
expect "a personal file that git does not ignore: the organization convention still applies" 1 "$(msg "$REPO" "ABC-1: fine")"
mkdir -p "$WORK/no-org/hooks"
cp "$CHECK" "$HERE/resolve-convention-pattern.sh" "$HERE/../lib/yaml-subset.awk" \
  "$HERE/../lib/standards-checkout.sh" "$HERE/../lib/automation-conventions.sh" \
  "$HERE/../lib/automation-conventions-query.jq" "$HERE/../lib/automation-conventions-query.mjs" \
  "$WORK/no-org/hooks"
NO_ORG_CHECK="$WORK/no-org/hooks/commit-msg-convention.sh"
new_repo ""
expect "no organization convention beside the hook, no pattern: nothing is enforced" 0 "$(msg "$REPO" "junk subject" "$NO_ORG_CHECK")"
personal "$REPO"
expect "personal pattern, no team pattern: a matching subject passes" 0 "$(msg "$REPO" "ABC-1: fine" "$NO_ORG_CHECK")"
expect "personal pattern, no team pattern: another subject fails" 1 "$(msg "$REPO" "junk subject" "$NO_ORG_CHECK")"
err="$(refusal "$REPO" "$NO_ORG_CHECK")"
expect "the failure names the personal file and asks for no pull request" "yes|no" \
  "$(says "$err" 'subject_pattern in docs/conventions/source-control.local.yaml')|$(says "$err" 'pull request')"
new_repo "$CC"
personal "$REPO"
expect "personal pattern under a team pattern: a subject the team allows passes" 0 "$(msg "$REPO" "feat: add thing")"
expect "personal pattern under a team pattern: a subject only it allows fails" 1 "$(msg "$REPO" "ABC-1: fine")"

org_convention() {
  mkdir -p "$1/components/commit-convention"
  printf 'dialect: %s\n%s\n' "${3:-posix-ere}" "$2" >"$1/components/commit-convention/commit-convention.yml"
}
track_convention() { git -C "$1" add components/commit-convention; }
named_repo() {
  named_checkout="$REPO/.git/info/lefthook-remotes/rules-main"
  git init -q "$named_checkout"
  git -C "$named_checkout" remote add origin https://github.com/acme/rules
}
named_resolve() {
  NAMED_OUT="$(sh "$WORK/no-org/hooks/resolve-convention-pattern.sh" "$@" 2>"$WORK/named.err")"
  NAMED_RC=$?
}
new_repo "standards_repository: acme/rules"
named_resolve "$REPO" subject_pattern
expect "a named standards repository without a checkout enforces nothing and says how to fetch it" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(grep -q 'no checkout of acme/rules.*lefthook install' < <(head -c 300 "$WORK/named.err") && echo yes)"
named_repo
named_resolve "$REPO" subject_pattern
expect "a named checkout without the convention file is reported" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(grep -q 'the checkout of acme/rules holds no .*lefthook install' < <(head -c 300 "$WORK/named.err") && echo yes)"
org_convention "$named_checkout" "subject_pattern: '^STD-[0-9]+: .+'"
named_resolve "$REPO" subject_pattern
expect "a convention file that git does not track in the named checkout is reported, not read" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(grep -q 'git does not track components/commit-convention/commit-convention.yml there. Fix: delete that file' < <(head -c 300 "$WORK/named.err") && echo yes)"
track_convention "$named_checkout"
named_resolve "$REPO" subject_pattern
expect "the lefthook checkout of the named standards repository supplies the subject" "0|^STD-[0-9]+: .+" "$NAMED_RC|$NAMED_OUT"
named_resolve "$REPO" pr_title_pattern
expect "a named convention without a title pattern enforces none" "1|" "$NAMED_RC|$NAMED_OUT"
named_resolve --layer "$REPO" subject_pattern
expect "--layer names the standards repository that supplied the pattern" \
  "components/commit-convention/commit-convention.yml of acme/rules" "$NAMED_OUT"
git init -q "$WORK/melodic-checkout"
git -C "$WORK/melodic-checkout" remote add origin https://github.com/melodic-software/standards
org_convention "$WORK/melodic-checkout" "subject_pattern: '^ENV: .+'"
track_convention "$WORK/melodic-checkout"
STANDARDS_DIR="$WORK/melodic-checkout" named_resolve "$REPO" subject_pattern
expect "STANDARDS_DIR, a checkout of melodic-software/standards, does not stand in for another repository" \
  "0|^STD-[0-9]+: .+" "$NAMED_RC|$NAMED_OUT"
org_convention "$WORK/other-checkout" "subject_pattern: '^ENV: .+'"
org_convention "$named_checkout" "subject_pattern: '^ENV: .+'" pcre
named_resolve "$REPO" subject_pattern
expect "a named convention in another dialect is reported, not enforced" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(grep -q "of acme/rules declares dialect 'pcre'" "$WORK/named.err" && echo yes)"
STANDARDS_DIR="$WORK/other-checkout" sh "$HERE/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern >"$WORK/named.out"
expect "the convention this library ships with wins over a named one" \
  "components/commit-convention/commit-convention.yml of melodic-software/standards" "$(<"$WORK/named.out")"

mkdir -p "$WORK/lone"
cp "$CHECK" "$WORK/lone/commit-msg-convention.sh"
new_repo "$TICKET"
expect "no resolver anywhere: passes rather than block blind" 0 "$(msg "$REPO" "junk subject" "$WORK/lone/commit-msg-convention.sh")"
lone_err="$(refusal "$REPO" "$WORK/lone/commit-msg-convention.sh")"
expect "no resolver anywhere: one notice that the check did not run and how to restore it" "1|yes|yes" \
  "$(grep -c . <<<"$lone_err")|$(says "$lone_err" 'did not run')|$(states_restore_fix "$lone_err" resolve-convention-pattern.sh "$WORK/lone")"
: >"$WORK/lone/resolve-convention-pattern.sh"
expect "an empty resolver gives the same notice" "$lone_err" "$(refusal "$REPO" "$WORK/lone/commit-msg-convention.sh")"

restored_parts() {
  local hook="$1" folder="$2" spoiled part state notice
  for spoiled in {missing,empty}\ {yaml-subset.awk,standards-checkout.sh} 'empty automation-conventions.sh'; do
    state="${spoiled% *}" part="${spoiled#* }"
    spoil_part "$state" "$folder/$part"
    notice="$(refusal "$REPO" "$hook")"
    expect "${folder#"$WORK"/}: with $part $state the notice names the fix and is not cut" "yes|no" \
      "$(states_restore_fix "$notice" "$part" "$folder")|$(says "$notice" '(cut at ')"
    cp "$HERE/../lib/$part" "$folder/"
    expect "${folder#"$WORK"/}: restoring the $state $part clears that" yes \
      "$(says "$(refusal "$REPO" "$hook")" 'this clone has no checkout of acme/rules')"
  done
}
new_repo 'standards_repository: acme/rules'
automation '{}'
restored_parts "$NO_ORG_CHECK" "$WORK/no-org/hooks"
mkdir "$WORK/no-org/lib"
restored_parts "$NO_ORG_CHECK" "$WORK/no-org/hooks"
mkdir -p "$WORK/apart/guardrails"
cp "$CHECK" "$HERE/resolve-convention-pattern.sh" "$WORK/apart/guardrails"
cp -R "$HERE/../lib" "$WORK/apart/lib"
restored_parts "$WORK/apart/guardrails/commit-msg-convention.sh" "$WORK/apart/lib"

mkdir -p "$WORK/stub"
cp "$CHECK" "$WORK/stub/commit-msg-convention.sh"
cat >"$WORK/stub/resolve-convention-pattern.sh" <<'EOF'
#!/bin/sh
[ -n "${STUB_ERR:-}" ] && printf '%s\n' "$STUB_ERR" >&2
[ -n "${STUB_OUT:-}" ] && printf '%s\n' "$STUB_OUT"
exit "${STUB_RC:-0}"
EOF
new_repo ""
stub() {
  printf '%s\n' "$4" >"$WORK/msg"
  STUB_STDOUT="$(cd "$REPO" && STUB_RC="$1" STUB_ERR="$2" STUB_OUT="$3" "$SH" "$WORK/stub/commit-msg-convention.sh" "$WORK/msg" 2>"$WORK/stub.err")"
  STUB_EXIT=$?
  STUB_STDERR="$(<"$WORK/stub.err")"
}
has() { grep -q -- "$1" <<<"$STUB_STDERR" && echo yes || echo no; }
stub 1 "" "" "junk subject"
expect "resolver exit 1, empty stderr: exit 0 and nothing printed" "0|" "$STUB_EXIT|$STUB_STDERR$STUB_STDOUT"
stub 1 "resolve-convention-pattern: broken pointer" "" "junk subject"
expect "resolver exit 1 with stderr: exit 0, one notice holding the diagnostic" "0|1|yes|yes" \
  "$STUB_EXIT|$(grep -c . <<<"$STUB_STDERR")|$(has 'did not run')|$(has 'broken pointer')"
stub 2 "resolve-convention-pattern: usage" "" "junk subject"
expect "resolver exit 2: exit 0, one notice holding the diagnostic" "0|1|yes|yes" \
  "$STUB_EXIT|$(grep -c . <<<"$STUB_STDERR")|$(has 'did not run')|$(has 'usage')"
stub 2 "" "" "junk subject"
expect "resolver exit 2, no stderr: exit 0 and the notice names the status" "0|yes" \
  "$STUB_EXIT|$(has 'exit status 2')"
long_err="resolve-convention-pattern: $(printf 'x%.0s' {1..1000})"
stub 2 "$long_err" "" "junk subject"
expect "a resolver diagnostic over 1000 bytes is cut and says so" "0|yes" \
  "$STUB_EXIT|$(has '" (cut at 1000 bytes)\.$')"
stub 2 "resolve-convention-pattern: usage" "" "junk subject"
expect "a short resolver diagnostic carries no cut marker" "no" "$(has '(cut at ')"
stub 0 "" "^[A-Z]+-[0-9]+: .+" "junk subject"
expect "a resolved convention still rejects a non-matching subject" 1 "$STUB_EXIT"
stub 0 "" "^[A-Z]+-[0-9]+: .+" "ABC-1: fine"
expect "a resolved convention still passes a matching subject" "0|" "$STUB_EXIT|$STUB_STDERR"

new_repo "$TICKET"
cat >"$REPO/automation.json" <<'JSON'
{
  "schemaVersion": 1,
  "conventions": {
    "sourceControl": {
      "subjectPattern": "^AUTO-[0-9]+: .+",
      "prTitlePattern": "^PR-[0-9]+: .+"
    }
  }
}
JSON
expect "untracked automation.json is ignored; tracked source-control.yaml still applies" 0 "$(msg "$REPO" "ABC-1: from yaml")"
git -C "$REPO" add automation.json
expect "tracked automation.json subjectPattern wins over source-control.yaml" 0 "$(msg "$REPO" "AUTO-7: from json")"
expect "tracked automation.json rejects subjects that only source-control.yaml allowed" 1 "$(msg "$REPO" "ABC-1: from yaml")"
expect "automation.json --layer returns automation.json" "automation.json" \
  "$(sh "$HERE/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"
expect "automation.json prTitlePattern wins over source-control.yaml" "^PR-[0-9]+: .+" \
  "$(sh "$HERE/resolve-convention-pattern.sh" "$REPO" pr_title_pattern)"
err="$(refusal "$REPO")"
expect "automation.json refusal names conventions.sourceControl.subjectPattern in automation.json" yes \
  "$(says "$err" 'conventions.sourceControl.subjectPattern in automation.json')"

new_repo "$TICKET"
automation '{"schemaVersion":1}'
expect "automation.json without conventions falls back to docs/conventions/source-control.yaml" 0 "$(msg "$REPO" "ABC-1: fallback")"
expect "fallback --layer names docs/conventions/source-control.yaml" "docs/conventions/source-control.yaml" \
  "$(sh "$HERE/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"

new_repo ""
automation '{"schemaVersion":1}'
personal "$REPO"
expect "personal .local.yaml still applies when automation.json lacks conventions and no org pattern exists" 0 \
  "$(msg "$REPO" "ABC-1: personal" "$NO_ORG_CHECK")"
expect "personal .local.yaml still rejects non-matching subjects" 1 \
  "$(msg "$REPO" "junk subject" "$NO_ORG_CHECK")"

new_repo ""
automation '{"schemaVersion":1,"conventions":{"standardsRepository":"acme/rules"}}'
named_repo
org_convention "$named_checkout" "subject_pattern: '^AUTOSTD-[0-9]+: .+'"
track_convention "$named_checkout"
named_resolve "$REPO" subject_pattern
expect "automation.json conventions.standardsRepository resolves named standards checkout" "0|^AUTOSTD-[0-9]+: .+" \
  "$NAMED_RC|$NAMED_OUT"

new_repo "standards_repository: melodic-software/standards"
STANDARDS_DIR="$WORK/other-checkout" named_resolve "$REPO" subject_pattern
expect "a STANDARDS_DIR that is no git checkout is reported as that" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(says "$(<"$WORK/named.err")" "Fix: run git -C $WORK/other-checkout status and correct what it reports; if it finds no repository, replace that folder with a checkout")"
git init -q "$WORK/other-checkout"
track_convention "$WORK/other-checkout"
STANDARDS_DIR="$WORK/other-checkout" named_resolve "$REPO" subject_pattern
expect "once STANDARDS_DIR is a checkout, its convention is read" "0|^ENV: .+" "$NAMED_RC|$NAMED_OUT"

acme_std="$WORK/acme-corp-standards"
git init -q "$acme_std"
git -C "$acme_std" remote add origin https://github.com/acme-corp/standards.git
org_convention "$acme_std" "subject_pattern: '^ACME-[0-9]+: .+'"
track_convention "$acme_std"
new_repo "standards_repository: acme-corp/standards"
STANDARDS_DIR="$acme_std" named_resolve "$REPO" subject_pattern
expect "STANDARDS_DIR honors synthetic acme-corp/standards with matching origin" "0|^ACME-[0-9]+: .+" "$NAMED_RC|$NAMED_OUT"
STANDARDS_DIR="$acme_std" named_resolve --layer "$REPO" subject_pattern
expect "STANDARDS_DIR --layer names synthetic acme-corp/standards" \
  "components/commit-convention/commit-convention.yml of acme-corp/standards" "$NAMED_OUT"
err="$(STANDARDS_DIR="$acme_std" refusal "$REPO" "$NO_ORG_CHECK")"
expect "synthetic acme-corp/standards refusal names its shipped layer and how a repo overrides it" "yes|yes" \
  "$(says "$err" 'subject_pattern in components/commit-convention/commit-convention.yml of acme-corp/standards')|$(says "$err" "$own_pattern_fix")"
STANDARDS_DIR="$WORK/melodic-checkout" named_resolve "$REPO" subject_pattern
expect "STANDARDS_DIR with a mismatched origin URL is rejected for acme-corp/standards" "1||yes" \
  "$NAMED_RC|$NAMED_OUT|$(says "$(<"$WORK/named.err")" 'this clone has no checkout of acme-corp/standards')"
mkdir -p "$acme_std/components/lefthook"
cp -R "$HERE" "$HERE/../lib" "$acme_std/components/lefthook/"
expect "resolve-convention-pattern beside a synthetic acme-corp/standards checkout reports its origin slug" \
  "components/commit-convention/commit-convention.yml of acme-corp/standards" \
  "$(sh "$acme_std/components/lefthook/guardrails/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"
new_repo "standards_repository: Acme-Corp/Standards"
mixed_checkout="$REPO/.git/info/lefthook-remotes/Standards-main"
git init -q "$mixed_checkout"
git -C "$mixed_checkout" remote add origin https://github.com/Acme-Corp/Standards.git
org_convention "$mixed_checkout" "subject_pattern: '^MIXED-[0-9]+: .+'"
track_convention "$mixed_checkout"
named_resolve "$REPO" subject_pattern
expect "mixed-case lefthook-remotes folder resolves mixed-case standards_repository" "0|^MIXED-[0-9]+: .+" "$NAMED_RC|$NAMED_OUT"
cred_scheme="https://"
cred_auth="user:fake-auth-token"
git -C "$acme_std" remote set-url origin "${cred_scheme}${cred_auth}@git.example/standards"
cred_layer="$(sh "$acme_std/components/lefthook/guardrails/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"
expect "single-segment credentialed origin URL falls back without leaking userinfo" \
  "components/commit-convention/commit-convention.yml of the standards repository|no" \
  "$cred_layer|$(says "$cred_layer" 'fake-auth-token')"

new_repo "$TICKET"
automation '{broken-json'
err="$(sh "$HERE/resolve-convention-pattern.sh" "$REPO" subject_pattern 2>&1 >/dev/null)"
expect "malformed automation.json disables enforcement with diagnostic" "1|yes" \
  "$?|$(says "$err" 'automation.json does not parse')"

automation '{"conventions":{"sourceControl":{"subjectPattern":"^AUTO-[0-9]+: .+\n.*"}}}'
expect "a pattern in automation.json with a line break is refused, not read as two patterns" "1||yes" \
  "$(
    err="$(sh "$HERE/resolve-convention-pattern.sh" "$REPO" subject_pattern 2>&1 >"$WORK/out")"
    printf '%s|%s|%s' "$?" "$(<"$WORK/out")" "$(says "$err" 'gives conventions.sourceControl.subjectPattern a value that is empty, of the wrong type or has a control character')"
  )"
expect "that notice of the hook is not cut" no "$(says "$(refusal "$REPO")" '(cut at ')"

copy="$WORK/copy"
mkdir -p "$copy/components/lefthook"
cp -R "$HERE" "$HERE/../lib" "$copy/components/lefthook/"
git init -q "$copy"
org_convention "$copy" "subject_pattern: '^PLANTED-[0-9]+: .+'"
new_repo ""
err="$(sh "$copy/components/lefthook/guardrails/resolve-convention-pattern.sh" "$REPO" subject_pattern 2>&1 >"$WORK/out")"
expect "a convention file beside the script that git does not track there is not the organization's" "1||yes" \
  "$?|$(<"$WORK/out")|$(says "$err" 'git does not track the convention file beside this script as components/commit-convention/commit-convention.yml')"
track_convention "$copy"
expect "once git tracks it, it is read, also when the hook has GIT_DIR of another repository" "^PLANTED-[0-9]+: .+" \
  "$(GIT_DIR="$REPO/.git" sh "$copy/components/lefthook/guardrails/resolve-convention-pattern.sh" "$REPO" subject_pattern)"
other_owner() { GIT_TEST_ASSUME_DIFFERENT_OWNER=1 sh "$copy/components/lefthook/guardrails/resolve-convention-pattern.sh" "$REPO" subject_pattern 2>&1; }
err="$(other_owner)"
expect "a checkout that git refuses to read is reported as that, not as an untracked file" "1|yes" \
  "$?|$(says "$err" "Fix: run git -C $copy/components/lefthook/guardrails status")"
git config --file "$GIT_CONFIG_GLOBAL" safe.directory "$copy"
expect "after the correction that git status names, the file is read" "^PLANTED-[0-9]+: .+" "$(other_owner)"
rm "$GIT_CONFIG_GLOBAL"

no_reader="$WORK/no-reader"
mkdir "$no_reader"
for tool in awk git sed sh; do
  ln -s "$(command -v "$tool")" "$no_reader/$tool"
done
new_repo ""
automation '{"schemaVersion":1}'
err="$(PATH="$no_reader" sh "$HERE/resolve-convention-pattern.sh" "$REPO" subject_pattern 2>&1 >/dev/null)"
expect "without jq and node the diagnostic says what to install, not that the file is broken" "1|yes|no" \
  "$?|$(says "$err" 'install a working jq')|$(says "$err" 'does not parse')"

printf '#!/bin/sh\nexit 1\n' >"$no_reader/jq"
chmod +x "$no_reader/jq"
for tool in cat grep mktemp rm tr; do
  ln -s "$(command -v "$tool")" "$no_reader/$tool"
done
err="$( (cd "$REPO" && printf 'feat: x\n' >"$WORK/msg" && PATH="$no_reader" "$SH" "$CHECK" "$WORK/msg") 2>&1 >/dev/null)"
expect "a jq that fails to run is named, the consequence comes first and the fix is not cut" "yes|yes|no" \
  "$(says "$err" 'enforcement disabled: automation.json was not read, because the jq on PATH failed to run')|$(says "$err" 'Fix: install a working jq')|$(says "$err" '(cut at ')"

standalone="$WORK/standalone-rcp"
mkdir -p "$standalone"
cp "$HERE/resolve-convention-pattern.sh" "$HERE/../lib/yaml-subset.awk" "$HERE/../lib/standards-checkout.sh" "$HERE/../lib/automation-conventions.sh" "$HERE/../lib/automation-conventions-query.jq" "$HERE/../lib/automation-conventions-query.mjs" "$standalone/"

new_repo ""
mkdir -p "$REPO/config"
printf "subject_pattern: '^CFG-[0-9]+: .+'\n" >"$REPO/config/source-control.yaml"
git -C "$REPO" add config/source-control.yaml
git -C "$REPO" commit -q --no-gpg-sign -m "track config/source-control.yaml"
expect "tracked config/source-control.yaml alone resolves pattern" "^CFG-[0-9]+: .+" \
  "$(sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"
expect "tracked config/source-control.yaml alone reports its layer" "config/source-control.yaml" \
  "$(sh "$standalone/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"

mkdir -p "$REPO/docs/conventions"
printf "subject_pattern: '^LEGACY-[0-9]+: .+'\n" >"$REPO/docs/conventions/source-control.yaml"
git -C "$REPO" add docs/conventions/source-control.yaml
git -C "$REPO" commit -q --no-gpg-sign -m "also track legacy source-control.yaml"
expect "tracked config/source-control.yaml wins over tracked docs/conventions/source-control.yaml" "^CFG-[0-9]+: .+" \
  "$(sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"

git -C "$REPO" rm -q --cached config/source-control.yaml
git -C "$REPO" commit -q --no-gpg-sign -m "untrack config/source-control.yaml"
expect "untracked config/source-control.yaml does not shadow tracked docs/conventions/source-control.yaml" "^LEGACY-[0-9]+: .+" \
  "$(sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"
expect "layer names tracked docs/conventions/source-control.yaml when config/ is untracked" "docs/conventions/source-control.yaml" \
  "$(sh "$standalone/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"

new_repo ""
mkdir -p "$REPO/config"
printf 'config/*.local.yaml\n' >"$REPO/.gitignore"
git -C "$REPO" add .gitignore
git -C "$REPO" commit -q --no-gpg-sign -m "ignore local yaml"
printf "subject_pattern: '^LOCALCFG-[0-9]+: .+'\n" >"$REPO/config/source-control.local.yaml"
expect "ignored config/source-control.local.yaml supplies subject_pattern" "^LOCALCFG-[0-9]+: .+" \
  "$(sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"
expect "ignored config/source-control.local.yaml reports its layer" "config/source-control.local.yaml" \
  "$(sh "$standalone/resolve-convention-pattern.sh" --layer "$REPO" subject_pattern)"

wt_cfg="$WORK/wt-personal-cfg"
git -C "$REPO" worktree add -q -b wt-personal-cfg "$wt_cfg"
expect "linked worktree reads main checkout config/source-control.local.yaml" "^LOCALCFG-[0-9]+: .+" \
  "$(sh "$standalone/resolve-convention-pattern.sh" "$wt_cfg" subject_pattern)"
expect "linked worktree reports main checkout config/source-control.local.yaml layer" "$(cd "$REPO" && pwd -P)/config/source-control.local.yaml" \
  "$(sh "$standalone/resolve-convention-pattern.sh" --layer "$wt_cfg" subject_pattern)"
git -C "$REPO" worktree remove --force "$wt_cfg"

new_repo "standards_repository: acme/rules"
originless_std="$WORK/originless-standards"
git init -q -b main "$originless_std"
mkdir -p "$originless_std/components/commit-convention"
printf "subject_pattern: '^WRONG-[0-9]+: .+'\n" >"$originless_std/components/commit-convention/commit-convention.yml"
git -C "$originless_std" add components/commit-convention/commit-convention.yml
git -C "$originless_std" commit -q --no-gpg-sign -m "add originless pattern"
lefthook_acme="$REPO/.git/info/lefthook-remotes/rules-main"
git init -q -b main "$lefthook_acme"
git -C "$lefthook_acme" remote add origin "https://github.com/acme/rules.git"
mkdir -p "$lefthook_acme/components/commit-convention"
printf "subject_pattern: '^ACME-[0-9]+: .+'\n" >"$lefthook_acme/components/commit-convention/commit-convention.yml"
git -C "$lefthook_acme" add components/commit-convention/commit-convention.yml
git -C "$lefthook_acme" commit -q --no-gpg-sign -m "add acme pattern"
expect "matching lefthook checkout wins over originless STANDARDS_DIR" "^ACME-[0-9]+: .+" \
  "$(STANDARDS_DIR="$originless_std" sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"
rm -rf "$lefthook_acme"
expect "originless STANDARDS_DIR still applies when no matching lefthook checkout exists" "^WRONG-[0-9]+: .+" \
  "$(STANDARDS_DIR="$originless_std" sh "$standalone/resolve-convention-pattern.sh" "$REPO" subject_pattern)"

echo "commit-msg-convention: $PASS passed, $FAIL failed"
((FAIL == 0))
