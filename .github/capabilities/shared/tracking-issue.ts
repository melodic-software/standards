import type { GhApi } from "./github.ts";

export interface Tracker {
  repository: string;
  author: string;
  marker: string;
  title: string;
  recovered: string;
}

export function syncIssue(
  gh: GhApi,
  { repository, author, marker, title, recovered }: Tracker,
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
    gh(["--method", "POST", `${target}/comments`], { body: `${recovered}: ${runUrl}` });
    gh(["--method", "PATCH", target], { state: "closed", state_reason: "completed" });
    return;
  }
  if (issue) {
    const reopened = issue.state === "closed" ? { assignees: [] } : {};
    gh(["--method", "PATCH", `${issues}/${String(issue.number)}`], {
      title,
      state: "open",
      body,
      ...reopened,
    });
  } else {
    gh(["--method", "POST", issues], {
      title,
      type: "Bug",
      labels: ["recurring"],
      body,
    });
  }
}
