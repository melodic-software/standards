import {
  type IssueBodyContract,
  loadIssueBodyContract,
  renderContractIssueBody,
} from "#components/issue-body-contract/issue-body.mts";

import { OWNER } from "../shared/github.ts";

export const FLEET_AUDIT_ISSUE_TITLE = "Daily fleet audit fails on the default branch";
export const FLEET_AUDIT_ISSUE_MARKER =
  "<!-- melodic-software/standards maintenance-audit-action-pins -->";

const DOCS = `https://github.com/${OWNER}/standards/blob/main/components`;
const GOAL =
  "Bring the default branch back to a clean fleet audit. Until they are fixed, findings on the default branch leave a gap in workflow security, action pinning or dependency updates.";
const DEPENDABOT_FIX_NOTE = `Where a Dependabot finding names its own fix, make the change in the file it names, which can be the policy in \`${OWNER}/standards\`.`;
const NOT_A_FIX_BASE =
  "Not a fix: a `# zizmor: ignore` comment, deleting `.github/dependabot.yml` or one of its `updates` entries, a Dependabot exception whose reason is not true, or closing this issue while a check still fails";

export type FleetAuditIssueInput =
  | {
      readonly visibility: "public";
      readonly repository: string;
      readonly failedChecks: readonly string[];
      readonly runUrl: string;
      readonly contract?: IssueBodyContract;
    }
  | {
      readonly visibility: "private";
      readonly repository: string;
      readonly failedChecks: readonly string[];
      readonly findings: string;
      readonly runUrl: string;
      readonly contract?: IssueBodyContract;
    };

export function localCommand(name: string): string {
  return `BATCH_REPOSITORIES='[{"repository":"${name}"}]' ZIZMOR=zizmor node .github/capabilities/fleet-audit/audit-fleet.ts run-batch`;
}

function shortRepositoryName(repository: string): string {
  const slash = repository.lastIndexOf("/");
  return slash === -1 ? repository : repository.slice(slash + 1);
}

export function renderFleetAuditIssueBody(input: FleetAuditIssueInput): string {
  const resolvedContract = input.contract ?? loadIssueBodyContract();
  const actualHeading = resolvedContract.sections["actual-behavior"]?.heading ?? "Actual behavior";
  const repoName = shortRepositoryName(input.repository);
  const sections: Record<string, string> =
    input.visibility === "private"
      ? {
          goal: GOAL,
          "acceptance-criteria": `- Every finding listed under ${actualHeading} is resolved on the default branch. Proof: the daily audit rewrites this list and closes this issue once the default branch passes.`,
          constraints: [DEPENDABOT_FIX_NOTE, "", `${NOT_A_FIX_BASE}.`].join("\n"),
          "expected-behavior": `The default branch passes the [fleet audit](${DOCS}/zizmor/README.md#fleet-sweep): zizmor, action pins and the [Dependabot policy](${DOCS}/dependabot-policy/README.md).`,
          "actual-behavior": [
            `[This run](${input.runUrl}) found findings in: ${input.failedChecks.join(", ")}. The public log of the run shows only counts, so the findings are here:`,
            "",
            "```text",
            input.findings,
            "```",
          ].join("\n"),
          "steps-to-reproduce": [
            `Run this in a clone of \`${OWNER}/standards\` after \`npm run install:deps\`:`,
            "",
            "```sh",
            localCommand(repoName),
            "```",
          ].join("\n"),
        }
      : {
          goal: GOAL,
          "acceptance-criteria": `- Every finding of the checks named under ${actualHeading} in \`${input.repository}\` is resolved on the default branch. Proof: the next daily fleet audit passes with zero findings; close this issue once it passes (the audit does not close it).`,
          constraints: [
            `Merge the fix to the default branch of \`${input.repository}\`. ${DEPENDABOT_FIX_NOTE}`,
            "",
            `${NOT_A_FIX_BASE}, because the next audit reopens it.`,
          ].join("\n"),
          "expected-behavior": [
            `The default branch of \`${input.repository}\` passes all three checks with zero findings:`,
            "",
            `- **Audit with zizmor**: the workflows and actions pass [zizmor](${DOCS}/zizmor/README.md).`,
            `- **Check action pins**: every \`uses:\` ref is pinned as the \`unpinned-uses\` rule of the [same policy](${DOCS}/zizmor/README.md) requires.`,
            `- **Check Dependabot policy**: \`.github/dependabot.yml\` meets the [Dependabot policy](${DOCS}/dependabot-policy/README.md).`,
          ].join("\n"),
          "actual-behavior": [
            `The daily fleet audit failed on the default branch at: ${input.failedChecks.join(" and ")}.`,
            "",
            `Latest failing job: ${input.runUrl}`,
          ].join("\n"),
          "steps-to-reproduce": [
            `1. Run the daily [fleet audit](${DOCS}/zizmor/README.md#fleet-sweep) against the default branch of \`${input.repository}\`.`,
            `2. Open the failing job log at ${input.runUrl} and expand the group \`Audit ${repoName}\`. Each finding is an error line there. For a Dependabot finding, the log also prints the command that shows it in full.`,
          ].join("\n"),
        };

  return renderContractIssueBody({
    type: "bug",
    marker: FLEET_AUDIT_ISSUE_MARKER,
    sections,
    contract: resolvedContract,
  });
}
