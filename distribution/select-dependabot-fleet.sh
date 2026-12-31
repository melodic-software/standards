#!/usr/bin/env bash
set -euo pipefail

public="$(gh api --paginate 'orgs/melodic-software/repos?type=public&per_page=100' --jq '.[].full_name')"

jq -er --argjson local "${LOCAL_MERGE_AUTHORITIES:?}" \
  --arg public "$public" --arg includePrivate "${INCLUDE_PRIVATE_REPOSITORIES:?}" \
  --arg input "${INPUT_REPOSITORIES:-}" --arg reportOnly "${REPORT_ONLY:?}" '
  def valid_repository: test("^melodic-software/[a-z0-9._-]+\\z");
  if .schemaVersion != 1 or (.targets | type != "object" or length == 0)
  then error("invalid destination index") end
  | ((.targets | keys) + ["melodic-software/standards"] | unique) as $active
  | if any($active[]; valid_repository | not) then error("invalid repository in destination index") end
  | if ($local | type != "object" or any(.[]; type != "string" or (test("\\S") | not)))
    then error("each local merge authority needs a reason") end
  | if ($local | keys) - $active | length > 0
    then error("a local merge authority names an unknown repository") end
  | ($public | split("\n")) as $publicRepositories
  | if any($publicRepositories[]; . == "melodic-software/standards") | not
    then error("the list of public repositories is incomplete") end
  | (if $includePrivate == "true" then $active
     else $active - ($active - $publicRepositories) end) as $covered
  | ($covered - ($local | keys)) as $MERGE_REPOSITORIES
  | (if $input == "" then $MERGE_REPOSITORIES else
       $input | split(",") | map(gsub("^ +| +$"; "")) | unique
     end) as $selected
  | if any($selected[]; valid_repository | not) then error("invalid repository selection") end
  | (if $reportOnly == "false" then $selected - $MERGE_REPOSITORIES else $selected end) as $report
  | "merge=\(($selected - $report) | join(","))",
    "report=\($report | join(","))",
    "waiting=\($covered | map(split("/")[1]) | join(","))"
' "${DEST_PATHS_FILE:-distribution/dest-paths.json}" >>"${GITHUB_OUTPUT:?}"
