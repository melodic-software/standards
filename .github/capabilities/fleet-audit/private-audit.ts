import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { loadIssueBodyContract } from "#components/issue-body-contract/issue-body.mts";

import { callGhApi, failRun, report } from "../shared/github.ts";
import {
  readRetiredWorkflowRunCallers,
  readSyncTargets,
  trackPrivateRepositories,
} from "../shared/private-repositories.ts";
import type { BatchAuditReport } from "./fleet-plan.ts";
import {
  FLEET_AUDIT_ISSUE_MARKER,
  FLEET_AUDIT_ISSUE_TITLE,
  localCommand,
  renderFleetAuditIssueBody,
} from "./report-format.ts";
import { findGoneCallers } from "./retired-callers.ts";

const BATCH_ID = "private";
const MAX_FINDINGS_LENGTH = 50_000;

function formatFindings(output: string, cloneDir: string): string {
  const text = output
    .replaceAll(`${cloneDir}${path.sep}`, "")
    .replaceAll(/^::(?:end)?group::.*\n/gmu, "")
    .replaceAll(/^::error::/gmu, "")
    .replaceAll(/^(\s*)`{3,}/gmu, "$1'''")
    .trim();
  if (text.length <= MAX_FINDINGS_LENGTH) {
    return text;
  }
  const stepsHeading =
    loadIssueBodyContract().sections["steps-to-reproduce"]?.heading ?? "Steps to reproduce";
  return `${text.slice(0, MAX_FINDINGS_LENGTH)}\n[cut here; the command under ${stepsHeading} prints the rest]`;
}

function inspectRepository(name: string, script: string, token: string, runUrl: string) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "private-audit-"));
  try {
    const { stdout, stderr, status } = spawnSync(process.execPath, [script, "run-batch"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        BATCH_ID,
        BATCH_REPOSITORIES: JSON.stringify([{ repository: name }]),
        CLONE_TOKEN: token,
        GH_TOKEN: undefined,
        GITHUB_OUTPUT: path.join(scratch, "output"),
        GITHUB_STEP_SUMMARY: "",
        RUNNER_TEMP: scratch,
      },
    });
    const reportFile = path.join(scratch, "fleet-audit-reports", `batch-${BATCH_ID}.json`);
    const { results } = JSON.parse(fs.readFileSync(reportFile, "utf8")) as BatchAuditReport;
    const failedChecks = results.flatMap((result) => result.failedChecks);
    if (failedChecks.length === 0 && status !== 0) throw new Error(stderr + stdout);
    const findings = formatFindings(stdout, path.join(scratch, "repos", name));
    return {
      issueBody:
        failedChecks.length > 0
          ? renderFleetAuditIssueBody({
              visibility: "private",
              repository: name,
              failedChecks,
              findings,
              runUrl,
            })
          : undefined,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function runPrivateAudit(script: string): void {
  const {
    GH_TOKEN = "",
    GITHUB_REPOSITORY = "",
    GITHUB_RUN_ID = "",
    ISSUE_AUTHOR = "",
    PRIVATE_REPOSITORIES = "",
    PUBLIC_TOKEN = "",
  } = process.env;
  const repositories = PRIVATE_REPOSITORIES.split(",");
  const runUrl = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const { inspections, problems } = trackPrivateRepositories(
    callGhApi,
    {
      repositories,
      tracker: {
        author: ISSUE_AUTHOR,
        marker: FLEET_AUDIT_ISSUE_MARKER,
        title: FLEET_AUDIT_ISSUE_TITLE,
        recovered: "The default branch passes the fleet audit",
      },
      runUrl,
      diagnosis: `run \`${localCommand("<name>")}\` in a clone of standards for each private repository; it writes no issue and prints each error in full.`,
    },
    (name) => inspectRepository(name, script, GH_TOKEN, runUrl),
  );
  const failing = inspections.filter(({ issueBody }) => issueBody !== undefined).length;
  // This job runs daily and holds a token for the private targets and one for the public ones.
  const callers = findGoneCallers(
    readRetiredWorkflowRunCallers(),
    readSyncTargets(),
    (isPrivate) => (args) => callGhApi(args, undefined, isPrivate ? GH_TOKEN : PUBLIC_TOKEN),
    repositories,
  );
  const lines = [
    "## Fleet audit of private repositories",
    "",
    `- repositories audited: ${String(inspections.length)} of ${String(repositories.length)}`,
    `- with findings: ${String(failing)}`,
    ...[...problems, ...callers.problems, ...callers.gone].map((line) => `- ${line}`),
  ];
  report(`${lines.join("\n")}\n`);
  if (failing > 0) {
    failRun(
      `${String(failing)} private repositories have findings. Fix: correct the findings that the open issue "${FLEET_AUDIT_ISSUE_TITLE}" lists in each of them. Leaving the repository out is not a fix.`,
    );
  }
  if (problems.length > 0) {
    failRun(`The audit of the private repositories is incomplete. ${problems.join(" ")}`);
  }
  for (const line of [...callers.problems, ...callers.gone]) failRun(line);
}
