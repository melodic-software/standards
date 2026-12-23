#!/usr/bin/env bash
set -uo pipefail
root="$(git rev-parse --show-toplevel)"
# shellcheck source=harness/shell/lib.sh
source "$root/harness/shell/lib.sh"

script="$root/components/zizmor/file-issues.sh"
marker='<!-- melodic-software/standards maintenance-audit-action-pins -->'
scratch="$(mktemp -d)"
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

assert_bug_body() {
  local label="$1" body_file="$2" expected_failed="$3" expected_url="$4"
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
    section_content="$(awk -v h="$heading" '
      $0 == h { in_sec = 1; next }
      in_sec && /^## / { exit }
      in_sec && /[^[:space:]]/ { print }
    ' "$body_file")"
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
  actual_section="$(awk '
    $0 == "## Actual behavior" { in_sec = 1; next }
    in_sec && /^## / { exit }
    in_sec { print }
  ' "$body_file")"
  assert_contains "$label Actual behavior names failed checks" "$actual_section" "$expected_failed"
  assert_contains "$label Actual behavior includes job URL" "$actual_section" "$expected_url"

  severity_section="$(awk '
    $0 == "## Severity" { in_sec = 1; next }
    in_sec && /^## / { exit }
    in_sec && /[^[:space:]]/ { print; exit }
  ' "$body_file")"
  case "$severity_section" in
    low | medium | high | critical) pass "$label Severity is valid contract option ($severity_section)" ;;
    *) fail "$label Severity is valid contract option" "got '$severity_section'" ;;
  esac
}

title='Daily fleet audit fails on the default branch'
sample_url='https://github.com/melodic-software/standards/actions/runs/12345'
flagged_json="[{\"repository\":\"sample-repo\",\"failed\":[\"Audit with zizmor\",\"Check Dependabot policy\"],\"url\":\"${sample_url}\"}]"

log1="$scratch/create.log"
body1="$scratch/create.body"
out1="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=create MOCK_GH_LOG="$log1" MOCK_GH_BODY="$body1" \
  FLAGGED="$flagged_json" bash "$script" 2>&1)"
rc1=$?
assert_exit "create flow exits 0" 0 "$rc1"
assert_silent "create flow produces no stderr/stdout noise" "$out1"
assert_contains "create flow invokes gh issue create with --type Bug" "$(<"$log1")" \
  "issue create melodic-software/sample-repo Bug $title"
assert_bug_body "create flow" "$body1" "Audit with zizmor and Check Dependabot policy" "$sample_url"

log2="$scratch/reopen.log"
body2="$scratch/reopen.body"
out2="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=reopen MOCK_GH_LOG="$log2" MOCK_GH_BODY="$body2" \
  FLAGGED="$flagged_json" bash "$script" 2>&1)"
rc2=$?
assert_exit "reopen+edit flow exits 0" 0 "$rc2"
assert_contains "reopen+edit flow prints Updated confirmation" "$out2" "Updated melodic-software/sample-repo#42"
assert_eq "reopen+edit calls api, reopen, edit in order" $'api\nissue reopen 42 melodic-software/sample-repo\nissue edit 42 melodic-software/sample-repo '"$title" "$(<"$log2")"
assert_bug_body "reopen+edit flow" "$body2" "Audit with zizmor and Check Dependabot policy" "$sample_url"

log3="$scratch/open.log"
body3="$scratch/open.body"
out3="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=open MOCK_GH_LOG="$log3" MOCK_GH_BODY="$body3" \
  FLAGGED="$flagged_json" bash "$script" 2>&1)"
rc3=$?
assert_exit "open-issue edit flow exits 0" 0 "$rc3"
assert_contains "open-issue edit flow prints Updated confirmation" "$out3" "Updated melodic-software/sample-repo#19"
assert_eq "open-issue edit skips reopen" $'api\nissue edit 19 melodic-software/sample-repo '"$title" "$(<"$log3")"
assert_bug_body "open-issue edit flow" "$body3" "Audit with zizmor and Check Dependabot policy" "$sample_url"

log4="$scratch/fail.log"
body4="$scratch/fail.body"
out4="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=create MOCK_GH_FAIL_CREATE=1 MOCK_GH_LOG="$log4" MOCK_GH_BODY="$body4" \
  FLAGGED="$flagged_json" bash "$script" 2>&1)"
rc4=$?
assert_nonzero "gh issue create failure propagates non-zero exit" "$rc4"
assert_contains "gh failure emits error annotation" "$out4" "::error::could not file the issue in melodic-software/sample-repo"

log5="$scratch/empty.log"
body5="$scratch/empty.body"
out5="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=create MOCK_GH_LOG="$log5" MOCK_GH_BODY="$body5" \
  FLAGGED='[{"repository":"sample-repo","failed":[],"url":""}]' bash "$script" 2>&1)"
rc5=$?
assert_nonzero "empty failed/url entry fails closed" "$rc5"
assert_contains "empty failed/url entry prints validation error" "$out5" "incomplete flagged entry"
assert_file_absent "empty failed/url entry does not invoke gh issue create" "$body5"

log6="$scratch/old-title.log"
body6="$scratch/old-title.body"
out6="$(PATH="$bin_dir:$PATH" MOCK_GH_MODE=old-title MOCK_GH_LOG="$log6" MOCK_GH_BODY="$body6" \
  FLAGGED="$flagged_json" bash "$script" 2>&1)"
rc6=$?
assert_exit "old-title issue flow exits 0" 0 "$rc6"
assert_contains "old-title issue is found through the marker" "$out6" "Updated melodic-software/sample-repo#23"
assert_eq "old-title issue is updated and retitled, not duplicated" $'api\nissue edit 23 melodic-software/sample-repo '"$title" "$(<"$log6")"
assert_bug_body "old-title issue flow" "$body6" "Audit with zizmor and Check Dependabot policy" "$sample_url"

[[ $FAILED -eq 0 ]] || exit 1
