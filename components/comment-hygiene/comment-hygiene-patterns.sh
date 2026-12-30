# shellcheck shell=bash

chp::_record_violation() {
  printf '%s%s:%s:%s\n' "${violation_prefix:-}" "$1" "$2" "$3"
  violations=$((violations + 1))
}

chp::_drop_mentions() {
  local mention
  local -a mentions=(
    'https?://[^[:space:]]+([[:space:]]|$)'
    '[[:alnum:]_][./]TODO([^[:alnum:]_]|$)'
    'TODO\.md([^[:alnum:]_]|$)'
    '(^|[^[:alnum:]_])(an?|the|each|every|any|no)[[:space:]]+TODO([[:space:]]*$|[[:space:]]+[^[:space:]:(]|[^[:alnum:]_[:space:]:(])'
  )
  for mention in "${mentions[@]}"; do
    while [[ "$line" =~ $mention ]]; do
      line="${line/"${BASH_REMATCH[0]}"/" ${BASH_REMATCH[${#BASH_REMATCH[@]} - 1]}"}"
    done
  done
}

chp::_scan_comment_line() {
  local lineno="${1%%:*}"
  local line="${1#*:}"

  shopt -u nocasematch
  while [[ "$line" =~ (^|[^[:alnum:]_])TODO\(([A-Za-z0-9_-]+/[A-Za-z0-9_.-]+)?#[0-9]+\) ]]; do
    line="${line/"${BASH_REMATCH[0]}"/"${BASH_REMATCH[1]} "}"
  done
  shopt -s nocasematch

  if [[ "$line" =~ (^|[^[:alnum:]_])(FIXME|HACK)([^[:alnum:]_]|$) ]]; then
    chp::_record_violation "$lineno" warning-marker "${BASH_REMATCH[2]}"
    return
  fi
  shopt -u nocasematch
  if [[ "$line" =~ (^|[^[:alnum:]_])XXX([^[:alnum:]_]|$) ]]; then
    shopt -s nocasematch
    chp::_record_violation "$lineno" warning-marker XXX
    return
  fi
  shopt -s nocasematch
  local whole_line="$line"
  chp::_drop_mentions
  if [[ "$line" =~ (^|[^[:alnum:]_])TODO([^[:alnum:]_]|$) ]]; then
    chp::_record_violation "$lineno" warning-marker TODO
    return
  fi
  line="$whole_line"

  if [[ "$line" =~ cc-issue ]]; then
    chp::_record_violation "$lineno" tracker-ref cc-issue
    return
  fi

  # GitHub closing keywords only close an issue when paired with a #number, so the # is required:
  # https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
  if [[ "$line" =~ (^|[^[:alnum:]_])(close[sd]?|fix(es|ed)?|resolve[sd]?)[[:space:]]+#[0-9]+ ]]; then
    chp::_record_violation "$lineno" tracker-ref closing-keyword
    return
  fi

  if [[ "$line" =~ (^|[^[:alnum:]_])(issues?|tracked)[[:space:]]*:?[[:space:]]*#?[0-9]+ ]]; then
    chp::_record_violation "$lineno" tracker-ref issue-reference
    return
  fi

  # '_' stays in the owner class: Enterprise Managed User logins end in '_SHORTCODE':
  # https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/iam-configuration-reference/username-considerations-for-external-authentication
  if [[ "$line" =~ (^|[^[:alnum:]_/.-])[A-Za-z0-9_-]+/[A-Za-z0-9._-]+#[0-9]+ ]]; then
    chp::_record_violation "$lineno" tracker-ref repo-issue
    return
  fi

  if [[ "$line" =~ (^|[^[:alnum:]_])GH-[0-9]+ ]]; then
    chp::_record_violation "$lineno" tracker-ref gh-reference
    return
  fi

  if [[ "$line" =~ (^|[^[:alnum:]_])PR[[:space:]]*#[0-9]+ ]]; then
    chp::_record_violation "$lineno" tracker-ref pr-reference
    return
  fi
}

chp::scan_text() {
  local content="$1"
  local entry violations=0
  local nocase_was=0

  if shopt -q nocasematch; then
    nocase_was=1
  else
    shopt -s nocasematch
  fi

  local comment_re='^[[:space:]]*(//|#|/\*|\*|<!--)'
  if [[ "$content" == *$'\n'* ]]; then
    while IFS= read -r entry; do
      chp::_scan_comment_line "$entry"
    done < <(awk '/^[[:space:]]*(\/\/|#|\/\*|\*|<!--)/ { print NR ":" $0 }' <<<"$content")
  elif [[ "$content" =~ $comment_re ]]; then
    chp::_scan_comment_line "1:$content"
  fi

  if [[ $nocase_was -eq 0 ]]; then
    shopt -u nocasematch
  fi
  if [[ $violations -gt 0 ]]; then
    return 1
  fi
  return 0
}

chp::scan_files() {
  local file files=()
  for file in "$@"; do
    if [[ -f "$file" ]]; then
      files+=("$file")
    fi
  done
  [[ ${#files[@]} -gt 0 ]] || return 0

  # getline, because awk takes an operand with "=" for an assignment and not for a file:
  # https://pubs.opengroup.org/onlinepubs/9799919799/utilities/awk.html
  local comment_lines
  comment_lines="$(awk '
  function is_comment(line, file) {
    if (tolower(file) ~ /\.md$/) return line ~ /^[[:space:]]*<!--/
    return line ~ /^[[:space:]]*(\/\/|#|\/\*|\*|<!--)/
  }
  function has_marker_word_or_digit(line) {
    return tolower(line) ~ /todo|fixme|hack|xxx|cc-issue|[0-9]/
  }
  BEGIN {
    for (i = 1; i < ARGC; i++) {
      number = 0
      while ((status = (getline line < ARGV[i])) > 0) {
        number++
        gsub(/\000/, "", line)
        if (is_comment(line, ARGV[i]) && has_marker_word_or_digit(line)) print i - 1 ":" number ":" line
      }
      if (status < 0) exit 2
      close(ARGV[i])
    }
  }' "${files[@]}")" || return 2
  [[ -n "$comment_lines" ]] || return 0

  local entry violation_prefix violations=0
  local nocase_was=0
  if shopt -q nocasematch; then
    nocase_was=1
  else
    shopt -s nocasematch
  fi
  while IFS= read -r entry; do
    violation_prefix="${files[${entry%%:*}]}"$'\t'
    chp::_scan_comment_line "${entry#*:}"
  done <<<"$comment_lines"
  if [[ $nocase_was -eq 0 ]]; then
    shopt -u nocasematch
  fi
  [[ $violations -eq 0 ]]
}
