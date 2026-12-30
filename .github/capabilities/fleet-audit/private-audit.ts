import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { callGhApi, failRun, OWNER, report } from "../shared/github.ts";
import { renderBugBody } from "../shared/issue-body.ts";
import { trackPrivateRepositories } from "../shared/private-repositories.ts";
import type { BatchAuditReport } from "./fleet-plan.ts";

const BATCH_ID = "private";
const ISSUE_TITLE = "Daily fleet audit fails on the default branch";
const ISSUE_MARKER = "<!-- melodic-software/standards maintenance-audit-action-pins -->";
const DOCS = `https://github.com/${OWNER}/standards/blob/main/components`;
const MAX_FINDINGS_LENGTH = 50_000;

function localCommand(name: string): string {
  return `BATCH_REPOSITORIES='[{"repository":"${name}"}]' ZIZMOR=zizmor node .github/capabilities/fleet-audit/audit-fleet.ts run-batch`;
}

function formatFindings(output: string, cloneDir: string): string {
  const text = output
    .replaceAll(`${cloneDir}${path.sep}`, "")
    .replaceAll(/^::(?:end)?group::.*\n/gmu, "")
    .replaceAll(/^::error::/gmu, "")
    .replaceAll(/^(\s*)`{3,}/gmu, "$1'''")
    .trim();
  return text.length > MAX_FINDINGS_LENGTH
    ? `${text.slice(0, MAX_FINDINGS_LENGTH)}\n[cut here; the command under the steps to reproduce prints the rest]`
    : text;
}

export function renderIssueBody(
  name: string,
  failedChecks: readonly string[],
  findings: string,
  runUrl: string,
): string {
  return renderBugBody(ISSUE_MARKER, {
    goal: `The default branch of this repository passes the fleet audit, so that no gap is left in workflow security, action pinning or dependency updates.`,
    "acceptance-criteria": `- The default branch passes the fleet audit, with no check failing. Proof: the next daily audit passes and closes this issue.`,
    constraints: `Correct every finding on the default branch. Where a Dependabot finding names its own fix, make the change in the file it names, which can be the policy in \`${OWNER}/standards\`.

Not a fix: a \`# zizmor: ignore\` comment, deleting \`.github/dependabot.yml\` or one of its \`updates\` entries, a Dependabot exception whose reason is not true, or closing this issue while a check still fails.`,
    "expected-behavior": `The default branch passes the [fleet audit](${DOCS}/zizmor/README.md#fleet-sweep): zizmor, action pins and the [Dependabot policy](${DOCS}/dependabot-policy/README.md).`,
    "actual-behavior": `[This run](${runUrl}) found findings in: ${failedChecks.join(", ")}. The public log of the run shows only counts, so the findings are here. The daily audit rewrites this list.

\`\`\`text
${findings}
\`\`\``,
    "steps-to-reproduce": `Run this in a clone of \`${OWNER}/standards\` after \`npm run install:deps\`:

\`\`\`sh
${localCommand(name)}
\`\`\``,
  });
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
        failedChecks.length > 0 ? renderIssueBody(name, failedChecks, findings, runUrl) : undefined,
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
  } = process.env;
  const repositories = PRIVATE_REPOSITORIES.split(",");
  const runUrl = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const { inspections, problems } = trackPrivateRepositories(
    callGhApi,
    {
      repositories,
      tracker: {
        author: ISSUE_AUTHOR,
        marker: ISSUE_MARKER,
        title: ISSUE_TITLE,
        recovered: "The default branch passes the fleet audit",
      },
      runUrl,
      diagnosis: `run \`${localCommand("<name>")}\` in a clone of standards for each private repository; it writes no issue and prints each error in full.`,
    },
    (name) => inspectRepository(name, script, GH_TOKEN, runUrl),
  );
  const failing = inspections.filter(({ issueBody }) => issueBody !== undefined).length;
  const lines = [
    "## Fleet audit of private repositories",
    "",
    `- repositories audited: ${String(inspections.length)} of ${String(repositories.length)}`,
    `- with findings: ${String(failing)}`,
    ...problems.map((problem) => `- ${problem}`),
  ];
  report(`${lines.join("\n")}\n`);
  if (failing > 0) {
    failRun(
      `${String(failing)} private repositories have findings. Fix: correct the findings that the open issue "${ISSUE_TITLE}" lists in each of them. Leaving the repository out is not a fix.`,
    );
  }
  if (problems.length > 0) {
    failRun(`The audit of the private repositories is incomplete. ${problems.join(" ")}`);
  }
}
