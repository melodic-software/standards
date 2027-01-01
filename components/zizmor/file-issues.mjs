#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import process from "node:process";

import {
  FLEET_AUDIT_ISSUE_MARKER as MARKER,
  renderFleetAuditIssueBody,
  FLEET_AUDIT_ISSUE_TITLE as TITLE,
} from "../../.github/capabilities/fleet-audit/report-format.ts";
import { loadIssueBodyContract } from "../issue-body-contract/issue-body.mts";

const SEARCH_JQ = '[.items[] | {number, state, author: .user.login, body: (.body // "")[0:200]}]';

function gh(args, capture = false) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? error.status : null;
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed with exit ${String(status)}`, {
      cause: error,
    });
  }
}

const hasMarker = (text) => text.startsWith(`${MARKER}\n`) || text.startsWith(`${MARKER}\r\n`);

function fileIssue(entry, issueAuthor, contractPath) {
  const name = typeof entry?.repository === "string" ? entry.repository : "";
  const failed = Array.isArray(entry?.failed) ? entry.failed : [];
  const validFailed = failed.length > 0 && failed.every((x) => typeof x === "string" && x !== "");
  const url = typeof entry?.url === "string" ? entry.url : "";
  if (!name || !validFailed || !url) {
    const failedText = validFailed ? failed.join(" and ") : "";
    process.stderr.write(
      `::error::incomplete flagged entry (repository='${name}' failed='${failedText}' url='${url}')\n`,
    );
    return false;
  }
  const repository = `melodic-software/${name}`;
  const contract = contractPath ? loadIssueBodyContract(contractPath) : undefined;
  const body = renderFleetAuditIssueBody({
    visibility: "public",
    repository,
    failedChecks: failed,
    runUrl: url,
    ...(contract ? { contract } : {}),
  });
  const app = issueAuthor.replace(/\[bot\]$/u, "");
  const q = `q=repo:${repository} is:issue author:app/${app} in:body "${MARKER}"`;
  const raw = gh(["api", "-X", "GET", "search/issues", "-f", q, "--jq", SEARCH_JQ], true);
  const existing = JSON.parse(raw).find(
    (item) => item.author?.toLowerCase() === issueAuthor && hasMarker(item.body),
  );
  if (!existing) {
    gh(["issue", "create", "-R", repository, "--type", "Bug", "--title", TITLE, "--body", body]);
    return true;
  }
  const num = String(existing.number);
  if (existing.state === "closed") gh(["issue", "reopen", num, "-R", repository]);
  gh(["issue", "edit", num, "-R", repository, "--title", TITLE, "--body", body]);
  process.stdout.write(`Updated ${repository}#${num}\n`);
  return true;
}

const issueAuthor = (process.env.ISSUE_AUTHOR ?? "").toLowerCase();
let entries;
try {
  if (!issueAuthor) throw new Error("ISSUE_AUTHOR is required");
  if (!process.env.FLAGGED) throw new Error("FLAGGED JSON array is required");
  entries = JSON.parse(process.env.FLAGGED);
  if (!Array.isArray(entries)) throw new Error("FLAGGED must be a JSON array");
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

const contractPath = process.env.ISSUE_BODY_CONTRACT_PATH;
let exitCode = 0;
for (const entry of entries) {
  const name = typeof entry?.repository === "string" ? entry.repository : "";
  try {
    if (fileIssue(entry, issueAuthor, contractPath)) continue;
  } catch (error) {
    if (error instanceof Error && error.message) process.stderr.write(`${error.message}\n`);
  }
  process.stdout.write(`::error::could not file the issue in melodic-software/${name}\n`);
  exitCode = 1;
}
process.exit(exitCode);
