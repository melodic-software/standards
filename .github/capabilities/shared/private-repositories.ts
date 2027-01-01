import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { callGhApi, type GhApi, OWNER } from "./github.ts";
import { syncIssue, type Tracker } from "./tracking-issue.ts";

interface Repository {
  name: string;
  private?: boolean;
  visibility?: string;
  archived: boolean;
}

interface PrivateTracking {
  repositories: readonly string[];
  tracker: Omit<Tracker, "repository">;
  runUrl: string;
  diagnosis: string;
}

export function readPublicRepositories(gh: GhApi): Repository[] {
  const pages = gh([
    "--paginate",
    "--slurp",
    `orgs/${OWNER}/repos?type=public&per_page=100`,
  ]) as Repository[][];
  return pages
    .flat()
    .filter(
      (repo) => typeof repo.private === "boolean" && !repo.private && repo.visibility === "public",
    );
}

function readDestPaths() {
  return JSON.parse(fs.readFileSync("distribution/dest-paths.json", "utf8")) as {
    targets: Record<string, unknown>;
    retiredWorkflowRunCallers: string[];
  };
}

export function readSyncTargets(): string[] {
  return Object.keys(readDestPaths().targets);
}

export function readRetiredWorkflowRunCallers(): string[] {
  return readDestPaths().retiredWorkflowRunCallers;
}

export function listPrivateRepositories(gh: GhApi, syncTargets: readonly string[]): string[] {
  const publicNames = new Set(readPublicRepositories(gh).map((repo) => `${OWNER}/${repo.name}`));
  const names = syncTargets
    .filter((target) => !publicNames.has(target))
    .map((target) => target.slice(OWNER.length + 1));
  if (names.length === 0) {
    throw new Error(
      "no private repository found among the standards sync targets, so the read is broken",
    );
  }
  return names;
}

function describeStatuses(errors: readonly unknown[]): string {
  const statuses = errors.map(
    (error) => /\bHTTP \d{3}\b/u.exec(String(error))?.[0] ?? "no HTTP status",
  );
  return [...new Set(statuses)].join(", ");
}

export function trackPrivateRepositories<T extends { issueBody: string | undefined }>(
  gh: GhApi,
  { repositories, tracker, runUrl, diagnosis }: PrivateTracking,
  inspect: (name: string) => T,
): { inspections: T[]; problems: string[]; errors: unknown[] } {
  const inspections: T[] = [];
  const readErrors: unknown[] = [];
  const issueErrors: unknown[] = [];
  for (const name of repositories) {
    let inspection: T;
    try {
      inspection = inspect(name);
    } catch (error) {
      readErrors.push(error);
      continue;
    }
    inspections.push(inspection);
    try {
      syncIssue(gh, { ...tracker, repository: `${OWNER}/${name}` }, inspection.issueBody, runUrl);
    } catch (error) {
      issueErrors.push(error);
    }
  }
  const problems = [
    ...(readErrors.length > 0
      ? [
          `not audited: ${String(readErrors.length)} (${describeStatuses(readErrors)}). Fix: re-run this job. If it repeats, ${diagnosis} Leaving the repository out is not a fix.`,
        ]
      : []),
    ...(issueErrors.length > 0
      ? [
          `issue not updated: ${String(issueErrors.length)} (${describeStatuses(issueErrors)}). Fix: re-run this job. If it repeats, check that every private sync target in distribution/dest-paths.json has issues enabled and is not archived. Leaving the repository out is not a fix.`,
        ]
      : []),
  ];
  return { inspections, problems, errors: [...readErrors, ...issueErrors] };
}

function selectPrivateRepositories(): void {
  const names = listPrivateRepositories(callGhApi, readSyncTargets());
  process.stdout.write(names.map((name) => `::add-mask::${name}\n`).join(""));
  fs.appendFileSync(process.env.GITHUB_OUTPUT ?? "", `repositories=${names.join(",")}\n`, "utf8");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) selectPrivateRepositories();
