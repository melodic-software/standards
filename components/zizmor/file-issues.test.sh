#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

script="$root/components/zizmor/file-issues.sh"
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'
scratch="$(mktemp -d)" || exit 2
trap 'rm -rf "$scratch"' EXIT

bin_dir="$scratch/bin"
mkdir -p "$bin_dir"

cat >"$bin_dir/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
sub="${1:-}"
shift || true
case "$sub" in
  api)
    printf 'api\n' >>"$MOCK_GH_LOG"
    case "${MOCK_GH_MODE:-create}" in
      create)
        printf '[]\n'
        ;;
      reopen)
        printf '[{"number":42,"state":"closed","body":"<!-- melodic-software/standards maintenance-audit-action-pins -->\\nold"}]\n'
        ;;
      open)
        printf '[{"number":19,"state":"open","body":"<!-- melodic-software/standards maintenance-audit-action-pins -->\\nold"}]\n'
        ;;
      old-title)
        printf '[{"number":7,"state":"open","title":"Daily fleet audit fails on the default branch","body":"no marker"},{"number":23,"state":"open","title":"Daily zizmor sweep fails on the default branch","body":"<!-- melodic-software/standards maintenance-audit-action-pins -->\\nold"}]\n'
        ;;
      *)
        printf 'unexpected MOCK_GH_MODE: %s\n' "${MOCK_GH_MODE:-}" >&2
        exit 2
        ;;
    esac
    exit 0
    ;;
  issue)
    action="${1:-}"
    shift || true
    case "$action" in
      create)
        if [[ "${MOCK_GH_FAIL_CREATE:-0}" == 1 ]]; then
          exit 1
        fi
        repo='' issue_type='' issue_title='' body=''
        while [[ $# -gt 0 ]]; do
          case "$1" in
            -R) repo="$2"; shift 2 ;;
            --type) issue_type="$2"; shift 2 ;;
            --title) issue_title="$2"; shift 2 ;;
            --body) body="$2"; shift 2 ;;
            *) printf 'unexpected create arg: %s\n' "$1" >&2; exit 2 ;;
          esac
        done
        printf 'issue create %s %s %s\n' "$repo" "$issue_type" "$issue_title" >>"$MOCK_GH_LOG"
        printf '%s\n' "$body" >"$MOCK_GH_BODY"
        ;;
      reopen)
        num="${1:-}"
        shift || true
        repo=''
        while [[ $# -gt 0 ]]; do
          case "$1" in
            -R) repo="$2"; shift 2 ;;
            *) printf 'unexpected reopen arg: %s\n' "$1" >&2; exit 2 ;;
          esac
        done
        printf 'issue reopen %s %s\n' "$num" "$repo" >>"$MOCK_GH_LOG"
        ;;
      edit)
        num="${1:-}"
        shift || true
        repo='' issue_title='' body=''
        while [[ $# -gt 0 ]]; do
          case "$1" in
            -R) repo="$2"; shift 2 ;;
            --title) issue_title="$2"; shift 2 ;;
            --body) body="$2"; shift 2 ;;
            *) printf 'unexpected edit arg: %s\n' "$1" >&2; exit 2 ;;
          esac
        done
        printf 'issue edit %s %s %s\n' "$num" "$repo" "$issue_title" >>"$MOCK_GH_LOG"
        printf '%s\n' "$body" >"$MOCK_GH_BODY"
        ;;
      *)
        printf 'unexpected gh issue subcommand: %s\n' "$action" >&2
        exit 2
        ;;
    esac
    ;;
  *)
    printf 'unexpected gh subcommand: %s\n' "$sub" >&2
    exit 2
    ;;
esac
STUB
chmod +x "$bin_dir/gh"

section_lines() {
  awk -v h="$1" '
    $0 == h { in_sec = 1; next }
    in_sec && /^## / { exit }
    in_sec && /[^[:space:]]/ { print }
  ' "$2"
}

assert_bug_body() {
  local label="$1" body_file="$2"
  assert_file_exists "$label body file created" "$body_file"
  [[ -f "$body_file" ]] || return 0
  local body first_line
  body="$(<"$body_file")"
  first_line="$(head -n 1 "$body_file")"
  assert_eq "$label line 1 is exact dedup marker" "$marker" "$first_line"
  assert_not_contains "$label omits _No response_ sentinel" "$body" "_No response_"

  local heading section_content
  for heading in \
    "## Steps to reproduce" \
    "## Expected behavior" \
    "## Actual behavior" \
    "## Fix" \
    "## Severity" \
    "## Severity justification"; do
    assert_contains "$label includes $heading" "$body" "$heading"
    section_content="$(section_lines "$heading" "$body_file")"
    if [[ -n "$section_content" ]]; then
      pass "$label $heading has non-empty content"
    else
      fail "$label $heading has non-empty content" "section is empty"
    fi
  done

  local check
  for check in "Audit with zizmor" "Check action pins" "Check Dependabot policy"; do
    assert_contains "$label names the check $check" "$body" "**$check**"
  done
  assert_contains "$label links the Dependabot policy" "$body" \
    "https://github.com/melodic-software/standards/blob/main/components/dependabot-policy/README.md"
  assert_contains "$label says what is not a fix" "$body" "Not a fix:"
  assert_not_contains "$label does not call the audit a zizmor sweep" "$body" "zizmor sweep"

  local actual_section severity_section
  actual_section="$(section_lines "## Actual behavior" "$body_file")"
  assert_contains "$label Actual behavior names failed checks" "$actual_section" \
    "Audit with zizmor and Check Dependabot policy"
  assert_contains "$label Actual behavior includes job URL" "$actual_section" "$sample_url"

  severity_section="$(section_lines "## Severity" "$body_file")"
  severity_section="${severity_section%%$'\n'*}"
  case "$severity_section" in
    low | medium | high | critical) pass "$label Severity is valid contract option ($severity_section)" ;;
    *) fail "$label Severity is valid contract option" "got '$severity_section'" ;;
  esac
}

title='Daily fleet audit fails on the default branch'
sample_url='https://github.com/melodic-software/standards/actions/runs/12345'
flagged_json="[{\"repository\":\"sample-repo\",\"failed\":[\"Audit with zizmor\",\"Check Dependabot policy\"],\"url\":\"${sample_url}\"}]"

run_flow() {
  local name="$1" mode="$2" flagged="${3:-$flagged_json}"
  log="$scratch/$name.log"
  body_path="$scratch/$name.body"
  out="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE="$mode" MOCK_GH_LOG="$log" MOCK_GH_BODY="$body_path" \
    FLAGGED="$flagged" bash "$script" 2>&1)"
  rc=$?
}

run_flow create create
assert_exit "create flow exits 0" 0 "$rc"
assert_silent "create flow produces no stderr/stdout noise" "$out"
assert_contains "create flow invokes gh issue create with --type Bug" "$(<"$log")" \
  "issue create melodic-software/sample-repo Bug $title"
assert_bug_body "create flow" "$body_path"

run_flow reopen reopen
assert_exit "reopen+edit flow exits 0" 0 "$rc"
assert_contains "reopen+edit flow prints Updated confirmation" "$out" "Updated melodic-software/sample-repo#42"
assert_eq "reopen+edit calls api, reopen, edit in order" $'api\nissue reopen 42 melodic-software/sample-repo\nissue edit 42 melodic-software/sample-repo '"$title" "$(<"$log")"
assert_bug_body "reopen+edit flow" "$body_path"

run_flow open open
assert_exit "open-issue edit flow exits 0" 0 "$rc"
assert_contains "open-issue edit flow prints Updated confirmation" "$out" "Updated melodic-software/sample-repo#19"
assert_eq "open-issue edit skips reopen" $'api\nissue edit 19 melodic-software/sample-repo '"$title" "$(<"$log")"
assert_bug_body "open-issue edit flow" "$body_path"

MOCK_GH_FAIL_CREATE=1 run_flow fail create
assert_nonzero "gh issue create failure propagates non-zero exit" "$rc"
assert_contains "gh failure emits error annotation" "$out" "::error::could not file the issue in melodic-software/sample-repo"

run_flow empty create '[{"repository":"sample-repo","failed":[],"url":""}]'
assert_nonzero "empty failed/url entry fails closed" "$rc"
assert_contains "empty failed/url entry prints validation error" "$out" "incomplete flagged entry"
assert_file_absent "empty failed/url entry does not invoke gh issue create" "$body_path"

failing_cat="$scratch/failing-cat"
mkdir -p "$failing_cat"
printf '#!/bin/sh\nexit 1\n' >"$failing_cat/cat"
chmod +x "$failing_cat/cat"
for mode in create open; do
  PATH="$failing_cat:$PATH" run_flow "unrendered-$mode" "$mode"
  assert_nonzero "$mode flow fails when the issue body cannot be rendered" "$rc"
  assert_contains "$mode flow with an unrendered body emits an error annotation" "$out" \
    "::error::could not file the issue in melodic-software/sample-repo"
  assert_file_absent "$mode flow with an unrendered body calls no gh command" "$log"
done

run_flow old-title old-title
assert_exit "old-title issue flow exits 0" 0 "$rc"
assert_contains "old-title issue is found through the marker" "$out" "Updated melodic-software/sample-repo#23"
assert_eq "old-title issue is updated and retitled, not duplicated" $'api\nissue edit 23 melodic-software/sample-repo '"$title" "$(<"$log")"
assert_bug_body "old-title issue flow" "$body_path"

[[ $FAILED -eq 0 ]] || exit 1
