import process from "node:process";

import { OWNER } from "../shared/github.ts";
import { heading, renderBugBody } from "../shared/issue-body.ts";

// Prints the issue that components/zizmor/file-issues.sh files in a public repository.
const [marker = "", repository = "", failed = "", url = ""] = process.argv.slice(2);
const docs = `https://github.com/${OWNER}/standards/blob/main/components`;

process.stdout.write(
  renderBugBody(marker, {
    goal: `The default branch of \`${repository}\` passes the daily fleet audit, so that no gap is left in workflow security, action pinning or dependency updates.`,
    "acceptance-criteria": `- The default branch of \`${repository}\` passes all three checks with zero findings. Proof: the next daily audit passes. The audit does not close this issue, so close it then.`,
    constraints: `Correct every finding of the checks named under ${heading("actual-behavior")} in \`${repository}\` and merge the change to the default branch. For a Dependabot finding, the log also prints the command that shows it in full; where that finding names its own fix, make the change in the file it names, which can be the policy in \`${OWNER}/standards\`.

Not a fix: a \`# zizmor: ignore\` comment, deleting \`.github/dependabot.yml\` or one of its \`updates\` entries, a Dependabot exception whose reason is not true, or closing this issue while a check still fails, because the next audit reopens it.`,
    "expected-behavior": `The default branch of \`${repository}\` passes all three checks with zero findings:

- **Audit with zizmor**: the workflows and actions pass [zizmor](${docs}/zizmor/README.md).
- **Check action pins**: every \`uses:\` ref is pinned as the \`unpinned-uses\` rule of the [same policy](${docs}/zizmor/README.md) requires.
- **Check Dependabot policy**: \`.github/dependabot.yml\` meets the [Dependabot policy](${docs}/dependabot-policy/README.md).`,
    "actual-behavior": `The daily fleet audit failed on the default branch at: ${failed}.

Latest failing job: ${url}`,
    "steps-to-reproduce": `1. Run the daily [fleet audit](${docs}/zizmor/README.md#fleet-sweep) against the default branch of \`${repository}\`.
2. Open the failing job log at ${url} and expand the group \`Audit ${repository.slice(repository.indexOf("/") + 1)}\`. Each finding is an error line there.`,
  }),
);
