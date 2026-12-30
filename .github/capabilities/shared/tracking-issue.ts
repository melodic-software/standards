import process from "node:process";

import type { GhApi } from "./github.ts";

export interface Tracker {
  repository: string;
  author: string;
  assignee: string;
  marker: string;
  title: string;
  recovered: string;
}

function requireAssignee(issue: unknown, assignee: string): void {
  const { assignees = [] } = issue as { assignees?: { login: string }[] };
  if (assignees.some(({ login }) => login.toLowerCase() === assignee.toLowerCase())) return;
  throw new Error(
    "the issue was written, but GitHub dropped its assignee. Fix: assign the open issue by hand, and set ISSUE_ASSIGNEE in the workflow to a login that can be assigned there",
  );
}

export function syncIssue(
  gh: GhApi,
  { repository, author, assignee, marker, title, recovered }: Tracker,
  body: string | undefined,
  runUrl: string,
) {
  const issues = `repos/${repository}/issues`;
  const pages = gh([
    "--paginate",
    "--slurp",
    `${issues}?state=all&creator=${encodeURIComponent(author)}&per_page=100`,
  ]) as { number: number; state: string; body: string | null; pull_request?: unknown }[][];
  const tracked = pages
    .flat()
    .filter((issue) => !issue.pull_request && issue.body?.startsWith(marker));
  const issue = tracked.find(({ state }) => state === "open") ?? tracked[0];
  if (body === undefined) {
    if (issue?.state !== "open") return;
    const target = `${issues}/${String(issue.number)}`;
    gh(["--method", "POST", `${target}/comments`], {
      body: `${recovered}: ${runUrl}`,
    });
    gh(["--method", "PATCH", target], { state: "closed", state_reason: "completed" });
    return;
  }
  if (issue) {
    const isClosed = issue.state === "closed";
    const written = gh(["--method", "PATCH", `${issues}/${String(issue.number)}`], {
      title,
      state: "open",
      body,
      ...(isClosed ? { assignees: [assignee] } : {}),
    });
    if (isClosed) requireAssignee(written, assignee);
  } else {
    const written = gh(["--method", "POST", issues], {
      title,
      type: "Bug",
      labels: ["recurring"],
      assignees: [assignee],
      body,
    });
    requireAssignee(written, assignee);
  }
}

export function listAssigned(body: Record<string, unknown>): { login: string }[] {
  return ((body.assignees ?? []) as string[]).map((login) => ({ login }));
}

export function readIssueAssignee(workflow: string): string {
  const { ISSUE_ASSIGNEE } = process.env;
  if (!ISSUE_ASSIGNEE) {
    throw new Error(
      `ISSUE_ASSIGNEE is empty, so nobody would hear of a new issue. Fix: set it in ${workflow} to the login of the person who acts on the issue.`,
    );
  }
  return ISSUE_ASSIGNEE;
}
