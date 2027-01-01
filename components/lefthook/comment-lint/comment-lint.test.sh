#!/usr/bin/env bash
set -uo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG CLAUDECODE AI_AGENT STANDARDS_DIR

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK="$HERE/comment-lint.sh"
PLUGIN="$(cd "$HERE/.." && pwd)"
# shellcheck source=../lib/real-tool.sh
source "$PLUGIN/lib/real-tool.sh"
# shellcheck source=../lib/git-hooks-test-helpers.sh
source "$PLUGIN/lib/git-hooks-test-helpers.sh"
FIXTURES="$HERE/fixtures"

WORK="$(mktemp -d)" || exit 2
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL="$WORK/no-global" GIT_CONFIG_NOSYSTEM=1

finding() {
  printf '%s:%s: comment outside the %s posture: ' "$1" "$2" "$3"
  printf 'delete it and hold its rule in a clearer name, type or structure, or in a test or a check that fails when somebody breaks it; put open work in an issue'
  [[ "$3" == none ]] || printf '; only where an outside source forces this code, keep the link to it, in at most 2 comment lines'
}
findings() {
  local file="$1" posture="$2" line
  shift 2
  for line; do
    finding "$file" "$line" "$posture"
    printf '\n'
  done
}
skipped() {
  printf 'code-tidying: comment lint skipped %s (%s)' "$1" "$2"
}
GENERATED='a generated or sync-managed marker in its first 10 lines'
NOT_A_FIX_NONE=$'\nNot a fix: a link, a restating comment, or a comment_lint_allow or comment_lint_exclude entry.'
NOT_A_FIX=$'\nNot a fix: a link to a source that does not force this code, a restating comment, or a comment_lint_allow or comment_lint_exclude entry.'

PYDIR="$WORK/py"
mkdir -p "$PYDIR"
REAL_PY=""
while IFS= read -r candidate; do
  if "$candidate" -c 'import pygments' >/dev/null 2>&1; then
    REAL_PY="$candidate"
    break
  fi
done < <(type -ap python3)

n=0
new_repo() {
  n=$((n + 1))
  REPO="$WORK/r$n"
  git init -q -b main "$REPO"
  git -C "$REPO" config user.name t
  git -C "$REPO" config user.email t@example.invalid
  mkdir -p "$REPO/docs/conventions"
  printf '%s\n' "$@" >"$REPO/docs/conventions/comment-policy.yaml"
  printf 'x=1\n' >"$REPO/seed.sh"
  git -C "$REPO" add -A
  commit_repo seed
}

lint_err() {
  local repo="$1"
  shift
  (cd "$repo" && bash "$CHECK" "$@" 2>&1 >/dev/null </dev/null)
}

check() {
  local err rc
  err="$(lint_err "$@")"
  rc=$?
  err="${err%"$NOT_A_FIX"}"
  printf '%s|%s' "$rc" "${err%"$NOT_A_FIX_NONE"}"
}

stage_text() {
  printf '%s' "$2" >"$REPO/$1"
  git -C "$REPO" add -- "$1"
}

commit_repo() {
  git -C "$REPO" commit -q -m "$1" --no-verify
}

stage_fixture() {
  local fixture="$1" target="$2"
  mkdir -p "$(dirname "$REPO/$target")"
  cp "$FIXTURES/$fixture" "$REPO/$target"
  git -C "$REPO" add -- "$target"
}

planted() {
  local target="$1" posture="$2" line
  while IFS=: read -r line _; do
    findings "$target" "$posture" "$line"
  done < <(grep -n PLANTED "$REPO/$target")
}

expect "--help prints the usage and exits 0" "0|yes" \
  "$(
    out="$(bash "$CHECK" --help 2>&1)"
    printf '%s|' "$?"
    [[ "$out" == *"comment_lint"* ]] && echo yes
  )"

new_repo 'comment_lint: block'
stage_text seed.sh $'x=1\n# a planted note\n'
out="$(TMPDIR="$WORK/missing" check "$REPO")"
expect "a temp folder that cannot be made: exit 2, and the fix is named" "2|yes" \
  "${out%%|*}|$(says "$out" 'then commit again. Not a fix: skipping the hook.')"
NOPY="$WORK/nopy"
mkdir -p "$NOPY"
for t in git bash sed awk cat mktemp rm dirname grep tr head mkdir pwd cp; do
  p="$(real_tool::path "$t")" && ln -s "$p" "$NOPY/$t"
done
out="$(cd "$REPO" && CLAUDECODE=1 PATH="$NOPY" bash "$CHECK" 2>&1)"
expect "missing python3: an agent fails with the install command and the skip key" "1|yes|yes" \
  "$?|$(grep -q '^FAIL: python3 missing. Install: ' <<<"$out" && echo yes)|$(grep -qF 'git -c checks.skipmissing=python3 commit' <<<"$out" && echo yes)"
out="$(cd "$REPO" && PATH="$NOPY" bash "$CHECK" 2>&1)"
expect "missing python3: a person gets a notice and exit 0" "0|yes" "$?|$(grep -q '^NOTICE: python3 missing' <<<"$out" && echo yes)"

if [[ -z "$REAL_PY" ]]; then
  echo "SKIP: no python3 on PATH imports pygments -- the judging cases are skipped"
  echo "comment-lint: $PASS passed, $FAIL failed"
  ((FAIL == 0))
  exit
fi

NOPYG="$WORK/nopygments"
mkdir -p "$NOPYG"
printf '#!/bin/sh\nexec "%s" -S "$@"\n' "$REAL_PY" >"$NOPYG/python3"
chmod +x "$NOPYG/python3"
expect "control: the stand-in python3 cannot import pygments" 1 \
  "$(
    "$NOPYG/python3" -c 'import pygments' >/dev/null 2>&1
    echo $?
  )"
out="$(cd "$REPO" && CLAUDECODE=1 PATH="$NOPYG:$NOPY" bash "$CHECK" 2>&1)"
expect "python3 without pygments: an agent fails naming pygments" "1|yes|yes" \
  "$?|$(grep -q '^FAIL: pygments missing. Install: ' <<<"$out" && echo yes)|$(grep -qF 'git -c checks.skipmissing=pygments commit' <<<"$out" && echo yes)"
git -C "$REPO" config checks.skipmissing pygments
out="$(cd "$REPO" && CLAUDECODE=1 PATH="$NOPYG:$NOPY" bash "$CHECK" 2>&1)"
expect "python3 without pygments, named in checks.skipmissing: skipped, exit 0" "0|SKIPPED: pygments (missing)" "$?|$out"
git -C "$REPO" config --unset checks.skipmissing
out="$(cd "$REPO" && PATH="$NOPYG:$NOPY" bash "$CHECK" 2>&1)"
expect "python3 without pygments: a person gets a notice and exit 0" "0|yes" "$?|$(grep -q '^NOTICE: pygments missing' <<<"$out" && echo yes)"

OWN="$WORK/own"
"$REAL_PY" -m venv --without-pip "$OWN"
OWN_PACKAGES="$("$OWN/bin/python3" -c 'import site; print(site.getsitepackages()[0])')"
printf 'x = 1\n' >"$OWN_PACKAGES/locked_package.py"
PINNING="$WORK/pinning"
cp -R "$PLUGIN" "$PINNING"
printf 'pygments==%s\n' "$("$REAL_PY" -c 'import pygments; print(pygments.__version__)')" \
  >"$PINNING/comment-lint/requirements.txt"
new_repo 'comment_lint: block'
stage_text planted.sh $'x=1\n# a planted note\n'
lint_beside_own_python() {
  PATH="$OWN/bin:${REAL_PY%/*}:$PATH" CLAUDECODE=1 CHECK="$PINNING/comment-lint/comment-lint.sh" check "$REPO"
}
in_own_python() {
  PATH="$OWN/bin:${REAL_PY%/*}:$PATH" python3 -c "$1" >/dev/null 2>&1
  printf '%s' "$?"
}
expect "control: the python3 of the repository imports its locked package and no pygments" "0|1" \
  "$(in_own_python 'import locked_package')|$(in_own_python 'import pygments')"
expect "a python3 without pygments before the pinned one: the planted comment fails" \
  "1|$(finding planted.sh 2 necessary)" "$(lint_beside_own_python)"
rm "$PINNING/comment-lint/comment-lint-warm.sh"
expect "the same without the warm start file" "1|$(finding planted.sh 2 necessary)" "$(lint_beside_own_python)"
cp "$PLUGIN/comment-lint/comment-lint-warm.sh" "$PINNING/comment-lint/"
mkdir "$OWN_PACKAGES/pygments"
printf '__version__ = "0.0.1"\n' >"$OWN_PACKAGES/pygments/__init__.py"
expect "a python3 with another pygments before the pinned one: the pinned one judges" \
  "1|$(finding planted.sh 2 necessary)" "$(lint_beside_own_python)"

rm -r "${OWN_PACKAGES:?}/pygments"
BY_FOLDER="$WORK/by-folder"
mkdir "$BY_FOLDER"
printf '#!/bin/sh\ncase "$PWD" in */comment-lint) exec "%s" "$@" ;; *) exec "%s" "$@" ;; esac\n' \
  "$REAL_PY" "$OWN/bin/python3" >"$BY_FOLDER/python3"
chmod +x "$BY_FOLDER/python3"
lint_beside_python_by_folder() {
  PATH="$BY_FOLDER:${REAL_PY%/*}:$PATH" CLAUDECODE=1 CHECK="$PINNING/comment-lint/comment-lint.sh" \
    timeout 60 bash -c 'cd "$1" && bash "$CHECK" 2>&1' _ "$REPO"
}
out="$(lint_beside_python_by_folder)"
expect "a python3 that depends on the folder before the pinned one: judged once, no endless handover" \
  "1|yes" "$?|$(grep -qF "$(finding planted.sh 2 necessary)" <<<"$out" && echo yes)"

UNPARSED="$WORK/unparsed"
mkdir -p "$UNPARSED"
printf '#!/bin/sh\nprintf "%%s\\n" "%s"\necho "comment-lint: bad.sh: not judged, the comment reader failed: boom" >&2\nexit 5\n' \
  "$(finding ok.sh 2 necessary)" >"$UNPARSED/python3"
chmod +x "$UNPARSED/python3"
for level in report block; do
  new_repo "comment_lint: $level"
  printf 'x=1\n# note\n' >"$REPO/ok.sh"
  printf 'y=1\n' >"$REPO/bad.sh"
  git -C "$REPO" add ok.sh bad.sh
  out="$(PATH="$UNPARSED:$PATH" lint_err "$REPO")"
  rc=$?
  expect "$level, one file unparsed: exit 2, and the other file's finding is still reported" "2|yes|yes" \
    "$rc|$(grep -qxF "$(finding ok.sh 2 necessary)" <<<"$out" && echo yes)|$(grep -qF 'bad.sh: not judged' <<<"$out" && echo yes)"
done

printf 'set -T\ntrap '\''[[ "$BASH_COMMAND" != judge_input=* ]] || sleep 0.5'\'' DEBUG\n' >"$WORK/slow-start"
new_repo 'comment_lint: block'
stage_text ok.sh $'x=1\n# note\n'
out="$(BASH_ENV="$WORK/slow-start" PATH="$UNPARSED:$PATH" lint_err "$REPO")"
rc=$?
expect "a judge that ends before the lint writes to it: exit 2, and its finding is still reported" "2|1|0" \
  "$rc|$(grep -cxF "$(finding ok.sh 2 necessary)" <<<"$out")|$(grep -cE 'unbound variable|ambiguous redirect' <<<"$out")"

for setting in '"posture":"none\n"' '"lint":""' '"lint":"block\n"'; do
  new_repo 'comment_lint: block'
  printf '{"conventions":{"commentPolicy":{%s}}}\n' "$setting" >"$REPO/automation.json"
  printf 'x=1\n# note\n' >"$REPO/ok.sh"
  git -C "$REPO" add ok.sh automation.json
  out="$(check "$REPO")"
  expect "automation.json with $setting fails the hook and names the setting" "2|1" \
    "${out%%|*}|$(grep -c "automation.json: conventions.commentPolicy.$(cut -d '"' -f 2 <<<"$setting") is not .* Fix: .* Not a fix: " <<<"$out")"
done

printf '#!/bin/sh\necho boom >&2\nexit 4\n' >"$UNPARSED/python3"
for level in report block; do
  new_repo "comment_lint: $level"
  stage_text ok.sh $'x=1\n# note\n'
  out="$(PATH="$UNPARSED:$PATH" lint_err "$REPO")"
  expect "$level, a judge that fails: exit 2, the failure named" "2|yes|yes" \
    "$?|$(grep -qx boom <<<"$out" && echo yes)|$(grep -q 'comment-lint.py exited 4 while' <<<"$out" && echo yes)"
done
policy="$REPO/docs/conventions/comment-policy.yaml"
printf 'comment_lint: report\n' >"$policy"
mkdir "$WORK/broken-diff"
printf '#!/bin/sh\ncase " $* " in *" -U0 "*) exit 3 ;; esac\nexec "%s" "$@"\n' "$(real_tool::path git)" >"$WORK/broken-diff/git"
chmod +x "$WORK/broken-diff/git"
out="$(PATH="$WORK/broken-diff:$PATH" lint_err "$REPO")"
expect "a change git cannot list exits 2" "2|yes" "$?|$(grep -q 'git exited 3 while' <<<"$out" && echo yes)"

printf '#!/bin/sh\nexec %q "$@"\n' "$REAL_PY" >"$PYDIR/python3"
chmod +x "$PYDIR/python3"
export PATH="$PYDIR:$PATH"

for fixture in shape1.py.txt shape2.sh.txt shape3.sh.txt shape5.yml.txt planted.sh.txt shape7.py.txt shape8.sh.txt \
  collection-expression.cs.txt directive-reason.sh.txt help-block.ps1.txt; do
  target="src/${fixture%.txt}"
  new_repo 'comment_lint: block'
  stage_fixture "$fixture" "$target"
  expect "block, $fixture: exactly the planted lines fail" "1|$(planted "$target" necessary)" "$(check "$REPO")"
done

new_repo 'comment_lint: block'
stage_fixture reworded-base.sh.txt src/reworded.sh
commit_repo base
stage_fixture reworded.sh.txt src/reworded.sh
expect "a reworded comment that lost its link fails, a reworded comment that already failed passes" \
  "1|$(planted src/reworded.sh necessary)" "$(check "$REPO")"

linked_block() {
  printf 'a=%s\nb=1\nc=1\n# The gateway closes idle sockets at 60s,\n%skeepalive=45\n' "$1" "$2" >"$REPO/a.sh"
  git -C "$REPO" add a.sh
}
LINK_LINE=$'# https://example.com/docs/idle-timeout\n'
new_repo 'comment_lint: block'
linked_block 1 "$LINK_LINE"
commit_repo base
linked_block 1 ''
expect "deleting only the link line fails the comment it leaves" "1|$(finding a.sh 4 necessary)" "$(check "$REPO")"
commit_repo unlink
git -C "$REPO" switch -q -c topic HEAD~1
linked_block 2 "$LINK_LINE"
commit_repo topic
git -C "$REPO" merge -q --no-commit --no-ff - >/dev/null 2>&1
expect "a merge does not answer for the link the other branch deleted" "0||" \
  "$(check "$REPO")|$(git -C "$REPO" show :a.sh | grep example)"

new_repo 'comment_lint: block'
stage_fixture permissions.yml.txt .github/workflows/permissions.yml
expect "block, a workflow: a reason on a permissions scope passes, except contents: read" \
  "1|$(planted .github/workflows/permissions.yml necessary)" "$(check "$REPO")"
new_repo 'comment_lint: block'
stage_fixture permissions.yml.txt src/permissions.yml
expect "block, the same YAML outside .github/workflows: every reason fails" \
  "1|$(findings src/permissions.yml necessary 4 5 10 11 12 16)" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_fixture quiet.sh.txt src/quiet.sh
expect "stay quiet: a --flag, \${#name}, a quoted # and a heredoc body are no comment" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_fixture shape2.sh.txt notes/shape2.txt
stage_fixture shape2.sh.txt notes/shape2.md
expect "a file whose extension is not in the code list is not judged" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_text seed.sh $'x=1\n# old note\n'
commit_repo old
stage_text seed.sh $'x=1\n# old note\ny=2\n'
expect "a comment on a line the change did not add never fails" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_text seed.sh $'if x; then\n# old note\ny=2\nfi\n'
commit_repo old
stage_text seed.sh $'if x; then\n  # old note\n  y=2\nfi\n'
expect "a formatter-only reindent of a file holding a comment passes" "0|" "$(check "$REPO")"
stage_text seed.sh $'if x; then\n  # old note\n  # new note\n  y=2\nfi\n'
expect "a comment added beside a reindented one still fails" "1|$(finding seed.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_text seed.sh $'A=""  # first note\nB=1   # second note\nC=2\n'
commit_repo old
stage_text seed.sh $'A="" # first note\nB=1 # second note\nC=2\n'
expect "a respaced line whose trailing comment is unchanged passes" "0|" "$(check "$REPO")"
stage_text seed.sh $'A="" # first notes\nB=1 # second note\nC=3 # third note\n'
expect "a changed trailing comment and a new one beside an unchanged one fail" \
  "1|$(findings seed.sh necessary 1 3)" "$(check "$REPO")"
stage_text seed.sh $'# first note\nA=""\nB=1 # second note\nC=2\n'
expect "a trailing comment moved onto its own line fails" "1|$(finding seed.sh 1 necessary)" "$(check "$REPO")"
stage_text seed.sh $'A="" # second note\nB=1 # second note\nD=4 # second note\nC=2\n'
expect "a trailing comment with no single base line fails on every copy" \
  "1|$(findings seed.sh necessary 1 2 3)" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_text a.py $'X = f(\'a\')  # why x\n'
commit_repo old
stage_text a.py $'X = f(\n    "a"\n)  # why x\n'
expect "a line the formatter wrapped keeps its unchanged trailing comment" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_fixture shape4.py.txt src/case.py
got="$(check "$REPO")"
todo='TODO in a comment: do the work now, or put it in an issue, and delete the comment; an issue number does not clear it; when the comment only mentions the word, write to-do'
expect "a TODO fails, also with an issue or beside a link; the note names what does not clear it" \
  "1|src/case.py:1: $todo
src/case.py:2: $todo
src/case.py:3: $todo|Not a fix for a TODO" \
  "$(grep -v '^Not a fix' <<<"$got")|$(sed -n 's/^\(Not a fix[^:]*\):.*/\1/p' <<<"$got")"
git -C "$REPO" mv src/case.py src/a:b.py
expect "a TODO in a path that holds a colon gets the note for a TODO" "Not a fix for a TODO" \
  "$(sed -n 's/^\(Not a fix[^:]*\):.*/\1/p' <<<"$(check "$REPO")")"
stage_text a.py $'x = 1  # why PLANTED\n'
expect "beside another finding, the note for ordinary comments prints too" "Not a fix|Not a fix for a TODO" \
  "$(sed -n 's/^\(Not a fix[^:]*\):.*/\1/p' <<<"$(check "$REPO")" | paste -sd '|')"

new_repo 'comment_lint: block'
old=$'# Why: the lock is held\nA=1\nB=1 # Invariant: sorted\n# TODO(#12): drop\nC=1\n'
stage_text a.sh "$old"
commit_repo old
stage_text a.sh "${old//=1/=2}"$'# Why: the lock is held here too\n'
expect "a change beside old comments that no longer pass fails only on the comment it adds" \
  "1|$(finding a.sh 6 necessary)" "$(check "$REPO")"

markers=('sync-managed: from lib/x.sh' '@generated' 'DO NOT EDIT' 'Code generated by protoc-gen-go. DO NOT EDIT.'
  'GENERATED from lib/x.sh by scripts/sync-shared-copies.sh. Do not edit this copy:' 'This file is generated; do not edit it'
  'Do not edit this file' 'do not edit by hand' 'Do NOT edit manually' 'do not edit directly' 'DO NOT EDIT -->')
new_repo 'comment_lint: block'
for i in "${!markers[@]}"; do
  {
    printf '#!/bin/sh\n# %s\n' "${markers[i]}"
    cat "$FIXTURES/shape2.sh.txt"
  } >"$REPO/gen$i.sh"
done
git -C "$REPO" add -A
got="$(check "$REPO")"
for i in "${!markers[@]}"; do
  expect "a file carrying '${markers[i]}' in its first 10 lines is skipped, and the skip is named" \
    "0|${#markers[@]}|1" \
    "${got%%|*}|$(wc -l <<<"$got" | tr -d ' ')|$(grep -cxF "$(skipped "gen$i.sh" "$GENERATED")" <<<"${got#*|}")"
done

for marker in 'that pair is sync-managed and read-only' 'do not edit the order below' 'Do not edit historical entries; add a new one instead.'; do
  new_repo 'comment_lint: block'
  {
    printf '#!/bin/sh\n# %s PLANTED\n' "$marker"
    cat "$FIXTURES/shape2.sh.txt"
  } >"$REPO/gen.sh"
  git -C "$REPO" add gen.sh
  expect "a hand-written '$marker' line is no generated marker: the file is judged" \
    "1|$(planted gen.sh necessary)" "$(check "$REPO")"
done

new_repo 'comment_lint: block'
printf '"""\n@generated by mypy-protobuf.  Do not edit manually!\n"""\nx: int  # a note\n' >"$REPO/gen.pyi"
printf '/*\n  This file is generated. Do not edit.\n*/\nint x; // a note\n' >"$REPO/gen.c"
git -C "$REPO" add gen.pyi gen.c
expect "a marker opening a docstring or an un-starred block comment line skips the file" \
  "0|$(skipped gen.c "$GENERATED")
$(skipped gen.pyi "$GENERATED")" "$(check "$REPO")"

for text in 'description: counts a finding in an @generated file' 'x: "// Code generated by protoc-gen-js. DO NOT EDIT."'; do
  new_repo 'comment_lint: block'
  printf '%s\n# a note PLANTED\n' "$text" >"$REPO/case.yaml"
  git -C "$REPO" add case.yaml
  expect "a marker outside a comment line skips nothing: '$text'" "1|$(planted case.yaml necessary)" "$(check "$REPO")"
done

new_repo 'comment_lint: block'
note=$'{{- /* renders\nthe title */ -}}\n'
printf '# Generated by chezmoi. Do not edit this file.\n%s' "$note" >"$REPO/printed.md.tmpl"
printf '{{ "x" }} # @generated\n%s' "$note" >"$REPO/beside.md.TMPL"
printf '{{- /* why: a = "b" */ -}}\n# DO NOT EDIT\n%s' "$note" >"$REPO/after.md.tmpl"
printf '{{- /* Generated by x: a = "b". Do not edit. */ -}}\n%s' "$note" >"$REPO/marked.md.tmpl"
printf '# T\n{{/* From\nlib/x.sh; do not edit by hand\n*/}}\n%s' "$note" >"$REPO/marked-below.md.tmpl"
printf '%s{{/* @generated */}}\n' "$(printf '#%.0s\n' {1..10})"$'\n' >"$REPO/marked-late.md.tmpl"
printf '%s' "$note" >>"$REPO/marked-late.md.tmpl"
git -C "$REPO" add -A
got="$(check "$REPO")"
expect "a template is skipped for a marker in a template comment, not for one in the text it prints" \
  "marked-below.md.tmpl marked.md.tmpl|after.md.tmpl beside.md.TMPL marked-late.md.tmpl printed.md.tmpl" \
  "$(sed -n 's/.*comment lint skipped \([^ ]*\) (a generated.*/\1/p' <<<"$got" | sort | xargs)|$(sed -n 's/^\(1|\)\{0,1\}\([^:]*\):[0-9]*: comment outside.*/\2/p' <<<"$got" | LC_ALL=C sort -u | xargs)"

new_repo 'comment_lint: block'
types=(fragments globalconfig hujson jq service timer user-data winget zsh)
want=()
for type in "${types[@]}"; do
  mark='#'
  [[ "$type" == hujson ]] && mark='//'
  printf '%s a note\n' "$mark" >"$REPO/a.$type"
  want+=("$(finding "a.$type" 1 necessary)")
done
printf '#cloud-config\nusers: []\n' >"$REPO/clean.user-data"
printf '# Title\n{{- /* renders\nthe title */ -}}\n' >"$REPO/z.md.tmpl"
git -C "$REPO" add -A
expect "each configuration type and a template comment over several lines is judged" \
  "1|$(printf '%s\n' "${want[@]}")
$(findings z.md.tmpl necessary 2 3)" "$(check "$REPO")"

new_repo 'comment_lint: block'
mkdir -p "$REPO/bin"
printf '#!/usr/bin/env bash\nx=1\n# a note PLANTED\n' >"$REPO/bin/tool"
printf '#!/usr/bin/env -S node --no-warnings\nconst x = 1; // a note PLANTED\n' >"$REPO/bin/run"
printf '#!/usr/bin/perl\n# a note\n' >"$REPO/bin/old"
printf '# a note\n' >"$REPO/NOTES"
printf 'a { color: red; } /* a note PLANTED */\n' >"$REPO/A.CSS"
git -C "$REPO" add bin NOTES A.CSS
expect "an extensionless sh or node script and an upper-case extension are judged; perl and no shebang are not" \
  "1|$(planted A.CSS necessary)
$(planted bin/run necessary)
$(planted bin/tool necessary)" "$(check "$REPO")"

new_repo 'comment_lint: report'
stage_fixture planted.sh.txt src/a.sh
expect "report: the finding prints and the commit is not blocked" "0|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block'
stage_fixture planted.sh.txt src/a.sh
stage_fixture planted.sh.txt src/b.sh
expect "several findings are followed by one line naming what is not a fix" \
  "$(finding src/a.sh 3 necessary)"$'\n'"$(finding src/b.sh 3 necessary)$NOT_A_FIX" \
  "$(lint_err "$REPO")"

for level in 'comment_lint: off' ''; do
  new_repo "$level"
  stage_fixture planted.sh.txt src/a.sh
  expect "level '${level:-unset}': silent, exit 0" "0|" "$(check "$REPO")"
done

new_repo 'comment_lint: loud'
stage_fixture planted.sh.txt src/a.sh
got="$(check "$REPO")"
expect "an unknown level fails with the allowed levels and the fix" "2|1" \
  "${got%%|*}|$(grep -c "comment_lint is 'loud', not off, report or block.* Fix: .* Not a fix: " <<<"$got")"

expect "the entry holds no named file descriptor and no coproc, which bash 3.2 lacks" "" \
  "$(grep -nE '(^|[^[:alnum:]_])coproc([[:space:]]|$)|[{][[:alnum:]_]+[}][<>]' "$CHECK")"

for setting in 'comment_posture: strip' 'doc_scope: some' 'class_c_max_lines: 0'; do
  new_repo 'comment_lint: block' "$setting"
  stage_fixture planted.sh.txt src/a.sh
  got="$(check "$REPO")"
  expect "an invalid ${setting%%:*} is named with its value, and the lint still runs" "1|1|1" \
    "${got%%|*}|$(grep -c "invalid ${setting%%:*} in docs/conventions/comment-policy.yaml: ${setting#*: }\. Fix: .* Not a fix: " <<<"$got")|$(grep -cxF "$(finding src/a.sh 3 necessary)" <<<"$got")"
done

for posture in explanatory strict balanced conservative; do
  new_repo 'comment_lint: block' "comment_posture: $posture"
  stage_fixture planted.sh.txt src/a.sh
  expect "posture $posture: the lint does not run" "0|" "$(check "$REPO")"
done

for posture in auto aggressive necessary; do
  new_repo 'comment_lint: block' "comment_posture: $posture"
  stage_fixture shape8.sh.txt src/a.sh
  expect "posture $posture reads as necessary: the link passes" "1|$(finding src/a.sh 4 necessary)" "$(check "$REPO")"
done

new_repo 'comment_lint: block' 'comment_posture: none'
stage_fixture shape8.sh.txt src/a.sh
expect "posture none: the linked run that necessary passes fails too" \
  "1|$(findings src/a.sh none 1 2 4)" "$(check "$REPO")"
expect "posture none: no link is offered as a fix" \
  "$(findings src/a.sh none 1 2 4)$NOT_A_FIX_NONE" \
  "$(lint_err "$REPO")"

new_repo 'comment_lint: block'
stage_text src.sh $'# a\n# b\n# https://example.com/x\nx=1\n'
expect "a three-line link paragraph is over the default class_c_max_lines of 2" \
  "1|$(findings src.sh necessary 1 2 3)" "$(check "$REPO")"

new_repo 'comment_lint: block' 'class_c_max_lines: 3'
stage_text src.sh $'# a\n# b\n# https://example.com/x\nx=1\n'
expect "class_c_max_lines: 3 passes the same three-line link paragraph" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block'
mkdir -p "$REPO/docs/adr" "$REPO/src"
printf '# 42\n' >"$REPO/docs/adr/0042-use-postgres.md"
printf 'x=1\n# See ADR-0042\ny=1\n# See docs/adr/0042\n' >"$REPO/src/a.sh"
git -C "$REPO" add -A
expect "a pointer to the repository's own decision record fails" \
  "1|$(findings src/a.sh necessary 2 4)" "$(check "$REPO")"

new_repo 'comment_lint: block'
printf 'comment_posture: none\n' >"$REPO/docs/conventions/comment-policy.local.yaml"
git -C "$REPO" add -A
stage_fixture shape8.sh.txt src/a.sh
expect "the personal override's posture is read too: none fails the link" 1 "$(
  got="$(check "$REPO")"
  printf '%s' "${got%%|*}"
)"

new_repo 'comment_lint: block'
printf 'comment_lint: off\n' >"$REPO/docs/conventions/comment-policy.local.yaml"
stage_fixture planted.sh.txt src/a.sh
expect "comment_lint in the personal override does not lower the level" "1|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

new_repo
printf 'comment_lint: block\n' >"$REPO/docs/conventions/code-tidying.yaml"
stage_fixture planted.sh.txt src/a.sh
expect "comment_lint in code-tidying.yaml is still read, named as a key to move" \
  "1|comment-settings: docs/conventions/code-tidying.yaml sets comment_lint; move them to docs/conventions/comment-policy.yaml
$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

new_repo
printf 'comment_posture: necessary\ncomment_lint: block\n' >"$REPO/docs/conventions/comment-policy.org.yaml"
stage_fixture planted.sh.txt src/a.sh
expect "the org file alone sets the level" "1|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"
printf 'comment_lint: off\n' >"$REPO/docs/conventions/comment-policy.yaml"
expect "a team level looser than the org one is named and the org level runs" \
  "1|comment-settings: docs/conventions/comment-policy.yaml sets comment_lint: off, looser than block in docs/conventions/comment-policy.org.yaml; block stands
$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

new_repo
stage_fixture planted.sh.txt src/a.sh
printf 'standards_repository: melodic-software/standards\n' >"$REPO/docs/conventions/source-control.yaml"
expect "a repository that names standards and has no org file blocks under the shipped baseline" \
  "1|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"
mkdir -p "$WORK/partial/components"
git init -q "$WORK/partial"
git -C "$WORK/partial" remote add origin https://github.com/melodic-software/standards
cp -R "$PLUGIN" "$WORK/partial/components/lefthook"
got="$(CHECK="$WORK/partial/components/lefthook/comment-lint/comment-lint.sh" check "$REPO")"
expect "a missing shipped baseline fails instead of reading as off" "2|yes" \
  "${got%%|*}|$(grep -q 'components/comment-policy/comment-policy.org.yaml is missing' <<<"$got" && echo yes)"
printf 'comment_lint: off\n' >"$REPO/docs/conventions/comment-policy.org.yaml"
expect "a weaker org file in a repository that names standards is named and not read" \
  "1|comment-settings: docs/conventions/comment-policy.org.yaml is not read, since docs/conventions/source-control.yaml takes the organization policy from melodic-software/standards. Fix: move this repository's own entries to docs/conventions/comment-policy.yaml and delete docs/conventions/comment-policy.org.yaml
$(finding src/a.sh 3 necessary)" "$(check "$REPO")"
printf 'standards_repository: acme/standards\n' >"$REPO/docs/conventions/source-control.yaml"
rm "$REPO/docs/conventions/comment-policy.org.yaml"
got="$(check "$REPO")"
expect "another standards repository without a checkout: the lint does not run and says how to fetch it" "0|yes" \
  "${got%%|*}|$(grep -q 'comment_lint acme/standards:.*lefthook install.*did not run' <<<"$got" && echo yes)"
named_checkout="$REPO/.git/info/lefthook-remotes/standards-main"
git init -q "$named_checkout"
git -C "$named_checkout" remote add origin https://github.com/acme/standards
named_policy="$named_checkout/components/comment-policy"
mkdir -p "$named_policy"
printf 'comment_lint: block\ncomment_posture: necessary\n' >"$named_policy/comment-policy.org.yaml"
git -C "$named_checkout" add components/comment-policy
expect "another standards repository with a checkout blocks under its baseline" \
  "1|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

new_repo
printf 'standards_repository: melodic-software/standards\n' >"$REPO/docs/conventions/source-control.yaml"
printf '{ "checks": {} }\n' >"$REPO/automation.json"
git -C "$REPO" add -A
commit_repo base
mkdir -p "$REPO/.git/info/lefthook-remotes"
ln -s "$(cd "$PLUGIN/../.." && pwd)" "$REPO/.git/info/lefthook-remotes/standards-main"
stated_marker="$(sed -n 's/.*"fixGuidance": ".* put `\([^`]*\)` on it.*/\1/p' "$PLUGIN/../literal-ban-policy/model-version.json")"
stated_marker="${stated_marker/<category>: <why>/outside-limit: the API takes only this name}"
MODEL_NAME='opus''-4-1'
hook_exits() {
  local hook codes=''
  for hook in standards-policy-ratchets standards-comment-lint; do
    (cd "$REPO" && sh "$REPO/.git/info/lefthook-remotes/standards-main/.lefthook/pre-commit/$hook.sh" >/dev/null 2>&1 </dev/null)
    codes+="$hook $? "
  done
  printf '%s' "$codes"
}
stage_text app.py "MODEL = \"$MODEL_NAME\""$'\n'
expect "a versioned model name without the marker fails the ratchets only" \
  "standards-policy-ratchets 1 standards-comment-lint 0 " "$(hook_exits)"
stage_text app.py "MODEL = \"$MODEL_NAME\"  # $stated_marker"$'\n'
stage_text app.js "// $stated_marker"$'\n'"export const model = \"$MODEL_NAME\";"$'\n'
stage_text app.sql "-- $stated_marker"$'\n'"SELECT '$MODEL_NAME';"$'\n'
stage_text app.css "/* $stated_marker */"$'\n'".m::before { content: \"$MODEL_NAME\"; }"$'\n'
stage_text app.html "<!-- $stated_marker -->"$'\n'"<p>$MODEL_NAME</p>"$'\n'
expect "the exception that the model-version message states passes both hooks" \
  "standards-policy-ratchets 0 standards-comment-lint 0 " "$(hook_exits)"

new_repo 'comment_lint_exclude:' '  - "own/**"'
printf 'comment_lint: block\ncomment_lint_exclude:\n  - "org/**"\n' >"$REPO/docs/conventions/comment-policy.org.yaml"
stage_fixture planted.sh.txt org/a.sh
stage_fixture planted.sh.txt own/b.sh
stage_fixture planted.sh.txt c.sh
expect "comment_lint_exclude: the org and team globs both apply" \
  "1|$(skipped org/a.sh 'comment_lint_exclude: org/**')
$(skipped own/b.sh 'comment_lint_exclude: own/**')
$(finding c.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block' 'comment_lint_allow:' '  - "silent-skip-ok:"' '  - "^# (test|case)-scope:"'
stage_text src.sh $'x=1 # silent-skip-ok: output discarded by design\n# test-scope: a b\n# plain note\n'
expect "comment_lint_allow patterns pass repository markers, and only those" "1|$(finding src.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block' 'comment_lint_allow:' '  - "a["'
stage_fixture planted.sh.txt src/a.sh
got="$(check "$REPO")"
expect "an allow pattern grep -E rejects is a tool failure, naming the setting" "2|yes" \
  "${got%%|*}|$(grep -q 'comment_lint_allow' <<<"${got#*|}" && echo yes)"

new_repo 'comment_lint: block' 'comment_lint_exclude:' '  - "vendor/pinned/**"'
stage_fixture planted.sh.txt vendor/pinned/a.sh
stage_fixture planted.sh.txt vendor/pinned/deep/b.sh
stage_fixture planted.sh.txt vendor/other.sh
expect "comment_lint_exclude: a file under the glob is skipped and named, a sibling outside it is judged" \
  "1|$(skipped vendor/pinned/a.sh 'comment_lint_exclude: vendor/pinned/**')
$(skipped vendor/pinned/deep/b.sh 'comment_lint_exclude: vendor/pinned/**')
$(finding vendor/other.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block' 'comment_lint_exclude:' '  - "gen/*.sh"' '  - "a?.sh"'
stage_fixture planted.sh.txt gen/a.sh
stage_fixture planted.sh.txt gen/sub/b.sh
stage_fixture planted.sh.txt ab.sh
stage_fixture planted.sh.txt abc.sh
expect "comment_lint_exclude: * and ? match within one path segment, never across /" \
  "1|$(skipped ab.sh 'comment_lint_exclude: a?.sh')
$(skipped gen/a.sh 'comment_lint_exclude: gen/*.sh')
$(finding abc.sh 3 necessary)
$(finding gen/sub/b.sh 3 necessary)" "$(check "$REPO")"

new_repo 'comment_lint: block' 'comment_lint_exclude:' '  - "**/x.sh"' '  - "p.q.sh"'
stage_fixture planted.sh.txt x.sh
stage_fixture planted.sh.txt p/q/x.sh
stage_fixture planted.sh.txt pzq.sh
expect "comment_lint_exclude: **/ matches zero or more segments, and . is literal" \
  "1|$(skipped p/q/x.sh 'comment_lint_exclude: **/x.sh')
$(skipped x.sh 'comment_lint_exclude: **/x.sh')
$(finding pzq.sh 3 necessary)" "$(check "$REPO")"

for setting in unset 'comment_lint_exclude:'; do
  new_repo 'comment_lint: block' "${setting#unset}"
  stage_fixture planted.sh.txt vendor/pinned/a.sh
  expect "comment_lint_exclude ${setting/comment_lint_exclude:/empty}: every file is judged" \
    "1|$(finding vendor/pinned/a.sh 3 necessary)" "$(check "$REPO")"
done

new_repo 'comment_lint: block'
printf 'comment_lint_exclude:\n  - "vendor/**"\n' >"$REPO/docs/conventions/comment-policy.local.yaml"
stage_fixture planted.sh.txt vendor/a.sh
expect "comment_lint_exclude in the personal override is not read" \
  "1|$(finding vendor/a.sh 3 necessary)" "$(check "$REPO")"

scaffold() {
  mkdir -p "$(dirname "$REPO/$1")"
  printf '#!/usr/bin/env bash\nset -euo pipefail\n\n# Seeds one planted defect.\n# Leaves it unstaged.\nx=1\n# a later note\n' >"$REPO/$1"
  git -C "$REPO" add -- "$1"
}
new_repo 'comment_lint: block' 'comment_lint_keep_opening:' '  - "evals/*/scaffold.sh"'
scaffold evals/case-a/scaffold.sh
scaffold evals/case-a/other.sh
scaffold evals/a/b/scaffold.sh
expect "comment_lint_keep_opening: a matching file's opening block passes, a later comment and a non-matching file's opening block fail" \
  "1|$(findings evals/a/b/scaffold.sh necessary 4 5 7)
$(findings evals/case-a/other.sh necessary 4 5 7)
$(finding evals/case-a/scaffold.sh 7 necessary)" "$(check "$REPO")"

for setting in unset 'comment_lint_keep_opening:'; do
  new_repo 'comment_lint: block' "${setting#unset}"
  scaffold evals/case-a/scaffold.sh
  expect "comment_lint_keep_opening ${setting/comment_lint_keep_opening:/empty}: the opening block is judged" \
    "1|$(findings evals/case-a/scaffold.sh necessary 4 5 7)" "$(check "$REPO")"
done

new_repo 'comment_lint: block'
printf 'comment_lint_keep_opening:\n  - "**"\n' >"$REPO/docs/conventions/comment-policy.local.yaml"
scaffold evals/case-a/scaffold.sh
expect "comment_lint_keep_opening in the personal override is not read" \
  "1|$(findings evals/case-a/scaffold.sh necessary 4 5 7)" "$(check "$REPO")"

new_repo 'comment_lint: block'
printf 'x=1\n# loose note\n' >"$REPO/loose.sh"
expect "--worktree judges an untracked file" "1|$(finding loose.sh 2 necessary)" "$(check "$REPO" --worktree)"

new_repo 'comment_lint: block'
stage_fixture planted.sh.txt src/a.sh
printf 'x=1\nz=0\ny=2\n' >"$REPO/src/a.sh"
expect "partly staged: the staged comment is judged, not the work tree" "1|$(finding src/a.sh 3 necessary)" "$(check "$REPO")"

hidden_doc() {
  printf '/// <summary>A.</summary>\ninternal class A { }\n' >"$REPO/A.cs"
  git -C "$REPO" add -A
}
NOT_A_DOC_FIX=$'\nNot a fix for a doc comment: making the code public or exported, or an ordinary comment in its place.'
new_repo 'comment_lint: block'
hidden_doc
expect "without doc_scope every doc comment passes" "0|" "$(check "$REPO")"

new_repo 'comment_lint: block' 'doc_scope: public'
hidden_doc
got="$(lint_err "$REPO")"
expect "doc_scope public: a doc comment on an internal class fails" "1" \
  "$(grep -c '^A.cs:1: doc comment on "internal class A", outside doc_scope public' <<<"$got")"
expect "doc_scope public: the output says what is not a fix" "$NOT_A_FIX$NOT_A_DOC_FIX" $'\n'"$(grep '^Not a fix' <<<"$got")"

new_repo 'comment_lint: block' 'doc_scope: public'
{
  printf '/// A line of text.\n%.0s' {1..50}
  printf 'public class A { }\n'
} >"$REPO/A.cs"
git -C "$REPO" add -A
expect "doc_scope public: a doc comment on a public class passes at any length" "0|" "$(check "$REPO")"

for c in 'code-tidying.yaml|comment_edit_scope: diff' 'code-tidying.local.yaml|comment_edit_scope: diff' \
  'comment-policy.local.yaml|comment_posture: necessary' 'comment-policy.local.yaml|# no policy key'; do
  unparsed="${c%%|*}"
  new_repo 'comment_lint: block'
  stage_text seed.sh $'x=1\n# a note\n'
  printf '%s\nno key here\n' "${c#*|}" >"$REPO/docs/conventions/$unparsed"
  got="$(check "$REPO")"
  expect "a $unparsed that holds '${c#*|}' and does not parse is named once, with the line and the fix, and the lint still runs" "1|1|1|1" \
    "${got%%|*}|$(grep -c "$unparsed" <<<"$got")|$(grep -c "none of the settings in docs/conventions/$unparsed were read: it does not parse at line 2: .* Fix: correct line 2, .* Not a fix: " <<<"$got")|$(grep -cxF "$(finding seed.sh 2 necessary)" <<<"$got")"
  printf '%s\n' "${c#*|}" >"$REPO/docs/conventions/$unparsed"
  expect "correcting that line of $unparsed clears it" "1|$(finding seed.sh 2 necessary)" "$(check "$REPO")"
done
for c in 'code-tidying.yaml|comment_edit_scope: diff' 'comment-policy.yaml|class_c_max_lines: 2' 'comment-policy.org.yaml|class_c_max_lines: 2'; do
  unparsed="${c%%|*}"
  new_repo '# no level here'
  stage_text seed.sh $'x=1\n# a note\n'
  printf '%s\nno key here\n' "${c#*|}" >"$REPO/docs/conventions/$unparsed"
  got="$(check "$REPO")"
  expect "a $unparsed that does not parse where no file gives a level is named once, and the lint says that it did not run" "0|2|1|1" \
    "${got%%|*}|$(wc -l <<<"$got" | tr -d ' ')|$(grep -c "$unparsed.* Fix: correct line 2, .* Not a fix: " <<<"$got")|$(grep -cx 'comment-settings: no other file gives comment_lint a level, so the comment lint did not run' <<<"$got")"
done
new_repo 'comment_lint: block'
printf 'comment_posture: necessary\nclass_c_max_lines: 2\n' >"$REPO/docs/conventions/comment-policy.local.yaml"
printf 'no key here\n' >"$REPO/docs/conventions/code-tidying.local.yaml"
expect "a file that does not parse and that the lint takes no setting from is not named" "0|" "$(check "$REPO")"

doc_context_repo() {
  new_repo 'comment_lint: block' 'doc_scope: public'
  mkdir -p "$REPO/m" "$REPO/g" "$REPO/config" "$REPO/shared"
  printf '{\n  "extends": [\n    "./config/base.json"\n  ]\n}\n' >"$REPO/tsconfig.json"
  printf '{"extends": "../shared/js"}\n' >"$REPO/config/base.json"
  printf '{"extends": "../tsconfig.json", "compilerOptions": {"checkJs": true}}\n' >"$REPO/shared/js.json"
  printf "@{\n    FunctionsToExport = @('Set-It')\n}\n" >"$REPO/m/a.psd1"
  printf '// Package g is.\npackage g\n' >"$REPO/g/doc.go"
  git -C "$REPO" add -A
  commit_repo context
  printf '/** @type {number} */\nlet a;\n' >"$REPO/a.js"
  printf 'function Set-It {\n<#\n.SYNOPSIS\nSets it.\n#>\n}\n' >"$REPO/m/b.ps1"
  printf '// Package g is.\npackage g\n' >"$REPO/g/a.go"
}
for mode in staged worktree; do
  doc_context_repo
  arguments=(--worktree)
  if [[ "$mode" == staged ]]; then
    git -C "$REPO" add -A
    arguments=()
  fi
  got="$(cd "$REPO" && bash "$CHECK" ${arguments[@]+"${arguments[@]}"} 2>&1 | sed '/^Not a fix/d; s/: delete.*//')"
  expect "$mode: unchanged type-checker, module and package files decide which doc comments pass" \
    'g/a.go:1: doc comment on "package g", outside doc_scope public (doc.go already holds the package doc)' "$got"
done

new_repo 'comment_lint: block'
git -C "$REPO" config diff.hide.textconv true
stage_text .gitattributes $'*.sh diff=hide\n'
stage_text a.sh $'x=1\n# a note\n'
expect "a diff driver that converts the text does not change which lines are judged" "1|$(finding a.sh 2 necessary)" "$(check "$REPO")"

COPY="$WORK/plugin"
mkdir -p "$COPY"/{git-hooks,scripts,lib/git-hooks}
cp "$HERE"/comment-lint.{sh,py} "$COPY/git-hooks"
cp "$HERE"/{comment-census,comment_diff,comment_lexers,comment_regions,doc_{blocks,comments,javascript,powershell},line_marks,shell_comments,todo_comments,workflow_permissions}.py "$HERE/comment-settings.sh" \
  "$HERE/code-extensions.txt" "$HERE"/{code-shebang,generated-marker}.ere "$COPY/scripts"
cp "$HERE/resolve-convention-home.sh" "$PLUGIN"/lib/{yaml-subset.awk,standards-checkout.sh} "$COPY/lib"
cp "$PLUGIN"/lib/{{check-lib,missing-tool}.sh,{changed-ranges,nul-blob-paths}.awk} "$COPY/lib/git-hooks"
new_repo 'comment_lint: block'
stage_text seed.sh $'x=1\n# a note\n'
expect "the plugin folder layout: each file finds its siblings" "1|$(finding seed.sh 2 necessary)" \
  "$(CHECK="$COPY/git-hooks/comment-lint.sh" check "$REPO")"

new_repo 'comment_lint: block'
stage_text small.sh $'x=1\ny=2\n'
expect "size guard: under-limit clean file passes" "0|" \
  "$(STANDARDS_COMMENT_LINT_MAX_LINES=10 check "$REPO")"
stage_text small.sh $'x=1\n# planted\ny=2\n'
expect "size guard: under-limit file with planted comment fails" "1|$(finding small.sh 2 necessary)" \
  "$(STANDARDS_COMMENT_LINT_MAX_LINES=10 check "$REPO")"

new_repo 'comment_lint: block'
bulk_lines=$'x=1\n# planted\n'
for i in 1 2 3 4 5 6 7 8; do
  bulk_lines+="v${i}=${i}"$'\n'
done
stage_text bulk.sh "$bulk_lines"
defer_out="$(cd "$REPO" && STANDARDS_COMMENT_LINT_MAX_LINES=5 bash "$CHECK" 2>&1)"
defer_rc=$?
expect "size guard: over-limit change defers to CI with diagnostic" "0|1|1" \
  "$defer_rc|$(grep -c 'comment lint deferred to CI (10 added line(s) across 1 candidate file(s) exceeds STANDARDS_COMMENT_LINT_MAX_LINES=5' <<<"$defer_out")|$(grep -c 'STANDARDS_COMMENT_LINT_MAX_LINES=0' <<<"$defer_out")"
expect "size guard: STANDARDS_COMMENT_LINT_MAX_LINES=0 disables the limit and judges the file" \
  "1|$(finding bulk.sh 2 necessary)" \
  "$(STANDARDS_COMMENT_LINT_MAX_LINES=0 check "$REPO")"
octal_out="$(cd "$REPO" && STANDARDS_COMMENT_LINT_MAX_LINES=08 bash "$CHECK" 2>&1)"
octal_rc=$?
expect "size guard: leading-zero STANDARDS_COMMENT_LINT_MAX_LINES=08 parses as decimal 8 and defers" "0|1" \
  "$octal_rc|$(grep -c 'STANDARDS_COMMENT_LINT_MAX_LINES=8' <<<"$octal_out")"
bad_limit_out="$(cd "$REPO" && STANDARDS_COMMENT_LINT_MAX_LINES=bogus bash "$CHECK" 2>&1)"
bad_limit_rc=$?
expect "size guard: invalid STANDARDS_COMMENT_LINT_MAX_LINES warns and falls back to default" "1|1|1" \
  "$bad_limit_rc|$(grep -c 'STANDARDS_COMMENT_LINT_MAX_LINES=bogus is not a non-negative integer; using default 5000' <<<"$bad_limit_out")|$(grep -cF "$(finding bulk.sh 2 necessary)" <<<"$bad_limit_out")"

new_repo 'comment_lint: block' 'comment_lint_exclude:' '  - "vendor/**"'
mkdir -p "$REPO/vendor"
stage_text vendor/big.sh "$bulk_lines"
stage_text app.sh $'x=1\n# planted\n'
excl_out="$(cd "$REPO" && STANDARDS_COMMENT_LINT_MAX_LINES=5 bash "$CHECK" 2>&1)"
excl_rc=$?
expect "size guard: excluded bulk file does not defer unexcluded small file" "1|0|1" \
  "$excl_rc|$(grep -c 'comment lint deferred to CI' <<<"$excl_out")|$(grep -cF "$(finding app.sh 2 necessary)" <<<"$excl_out")"

new_repo 'comment_lint: off'
stage_text bulk.sh "$bulk_lines"
expect "size guard: comment_lint off exits silently even over limit" "0|" \
  "$(STANDARDS_COMMENT_LINT_MAX_LINES=5 check "$REPO")"

echo "comment-lint: $PASS passed, $FAIL failed"
((FAIL == 0))
