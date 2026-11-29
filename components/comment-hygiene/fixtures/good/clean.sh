# shellcheck shell=bash
# A clean shell fixture: ordinary comments, deferred-work markers that name
# their issue, and no other markers or issue-tracker references. The
# comment-hygiene gate must pass this file.
# It uses UTF-8 and SHA-256 per ISO-8601, mitigating CVE-2025-30066.
# We fix 3 bugs and close the file handle without issue.
# TODO(#42): accept tab-separated input
# TODO(melodic-software/app#7): drop the fallback greeting
greeting="hello"
printf '%s\n' "$greeting"
