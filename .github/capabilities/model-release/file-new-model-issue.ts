import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  loadIssueBodyContract,
  parseBodySections,
  renderContractIssueBody,
  sectionHeading,
} from "#components/issue-body-contract/issue-body.mts";
import trustedActors from "#components/trusted-actors/trusted-actors.json" with { type: "json" };

import { downloadWithRetry, type Wait } from "../ci-tools/download-with-retry.ts";
import { callGhApi, failRun, type GhApi, report } from "../shared/github.ts";
import { listTrackedIssues, type TrackedIssue } from "../shared/tracking-issue.ts";
import { type Change, decideChange } from "./decide-change.ts";
import {
  compareSources,
  listIdsInMarkdown,
  type Model,
  parseModels,
  SOURCES,
} from "./detect-models.ts";

interface Options {
  readonly repository: string;
  readonly runUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly wait?: Wait;
}

const AUTHOR = "github-actions[bot]";
const MARKER = "<!-- melodic-software/standards on-claude-model-release -->";
const ACTION_REQUIRED = loadIssueBodyContract().comments.actionRequired;
const ACTION_REQUIRED_HEADING = `## ${ACTION_REQUIRED.heading}`;
const LIST = new Intl.ListFormat("en", { type: "conjunction" });

function label({ name, major, minor }: Model): string {
  const words = name.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return `Claude ${words.join(" ")} ${String(major)}${minor > 0 ? `.${String(minor)}` : ""}`;
}

const nameAll = (models: readonly Model[]) => LIST.format(models.map(label));

const code = (models: readonly Model[]) => models.map(({ id }) => `\`${id}\``).join(", ");

function findOwner(): string {
  const owner = trustedActors.actors.find(({ kind }) => kind === "human");
  if (!owner) throw new Error("components/trusted-actors/trusted-actors.json lists no human");
  return owner.login;
}

function renderModels(heading: string, models: readonly Model[]): string[] {
  const lines = models.map((model) => `- ${label(model)} (${code([model])})`);
  return lines.length > 0 ? [`**${heading}:**\n\n${lines.join("\n")}`] : [];
}

function renderBody(
  { current, superseded }: Change,
  { repository, runUrl }: Options,
  decisionLog: string | undefined,
): string {
  const testGuide = `https://github.com/${repository}/blob/main/components/global-agent-instructions/evals/README.md`;
  return renderContractIssueBody({
    type: "task",
    marker: MARKER,
    sections: {
      summary: `The global agent rules are re-tested on ${nameAll(current)}.`,
      motivation:
        "They were tuned on an earlier model, and a rule that a model follows without being told only costs context.",
      "acceptance-criteria": [
        "In this order, for each new model below. Nothing starts by itself.",
        "",
        "1. [ ] `/doctor prompt-audit` of Claude Code ran on the new model, and its findings are linked in a comment.",
        `2. [ ] [The test that removes rules](${testGuide}) ran on the new model, and its result is linked in a comment.`,
        "3. [ ] The owner approved each removal of a rule.",
      ].join("\n"),
      context: [
        ...renderModels("New", current),
        ...renderModels("Superseded", superseded),
        `Found by [this run](${runUrl}).`,
      ].join("\n\n"),
      ...(decisionLog ? { "decision-log": decisionLog } : {}),
    },
  });
}

function renderActionRequired(): string {
  const step = ACTION_REQUIRED.lines.find(({ id }) => id === "manual-step")?.label ?? "";
  const criteria = sectionHeading("acceptance-criteria");
  return `${ACTION_REQUIRED_HEADING}\n\n- [ ] @${findOwner()} **${step}:** Do the three steps under "${criteria}" in their order.\n`;
}

function hasActionRequired(gh: GhApi, issue: string): boolean {
  const pages = gh(["--paginate", "--slurp", `${issue}/comments?per_page=100`]) as {
    body: string;
    user: { login: string } | null;
  }[][];
  return pages
    .flat()
    .some(
      ({ body, user }) =>
        user?.login === AUTHOR && body.split(/\r?\n/u, 1)[0] === ACTION_REQUIRED_HEADING,
    );
}

function readContext(body: string): string {
  const heading = sectionHeading("context");
  return parseBodySections(body).find((section) => section.heading === heading)?.content ?? "";
}

function readDecisionLog(body: string): string | undefined {
  const [, log] = body.split(`<summary>${sectionHeading("decision-log")}</summary>`);
  return log?.slice(0, log.lastIndexOf("</details>")).trim();
}

function applyChange(
  gh: GhApi,
  change: Change,
  tracked: readonly TrackedIssue[],
  options: Options,
): void {
  const issues = `repos/${options.repository}/issues`;
  const { added, openIssue } = change;
  const openBody = tracked.find(({ number }) => number === openIssue)?.body ?? "";
  const text = {
    title: `Re-test the global agent rules on ${nameAll(change.current)}`,
    body: renderBody(change, options, readDecisionLog(openBody)),
  };
  let number = openIssue;
  if (number === undefined) {
    const details = { type: "Task", labels: ["recurring"], assignees: [findOwner()] };
    const created = gh(["--method", "POST", issues], { ...text, ...details });
    ({ number } = created as { number: number });
  } else if (added.length > 0) {
    gh(["--method", "POST", `${issues}/${String(number)}/comments`], {
      body: `${nameAll(added)} came out. The title and the text now name what to test.`,
    });
    gh(["--method", "PATCH", `${issues}/${String(number)}`], text);
  }
  if (!change.needsActionRequired) return;
  const comment = gh(["--method", "POST", `${issues}/${String(number)}/comments`], {
    body: renderActionRequired(),
  }) as { id: number };
  gh(["--method", "PUT", `${issues}/comments/${String(comment.id)}/pin`]);
}

export async function fileNewModelIssue(
  gh: GhApi,
  options: Options,
): Promise<{ summary: string; failures: string[] }> {
  const { repository, fetchImpl, wait } = options;
  const readings = await Promise.all(
    SOURCES.map(async (source) => {
      const download = await downloadWithRetry(source.url, { headers: {}, fetchImpl, wait });
      if ("text" in download) return { source, download };
      const { reason, attempts } = download.failure;
      return { source, download: { failure: `${reason} (attempts: ${String(attempts)})` } };
    }),
  );
  const { released, sdkOnly, failures } = compareSources(readings);
  const tracked = listTrackedIssues(gh, { repository, author: AUTHOR, marker: MARKER });
  const change = decideChange(
    released,
    tracked.map(({ number, state, body }) => ({
      number,
      isOpen: state === "open",
      models: parseModels(listIdsInMarkdown(readContext(body))),
      hasActionRequired:
        state === "open" && hasActionRequired(gh, `repos/${repository}/issues/${String(number)}`),
    })),
  );
  if (change) applyChange(gh, change, tracked, options);
  const lines = [
    `New: ${code(change?.added ?? []) || "none"}`,
    `Listed by an SDK but not confirmed as available, so no issue: ${code(sdkOnly) || "none"}`,
    `Failed sources: ${failures.join("; ") || "none"}`,
  ];
  const summary = `## New Claude models\n\n${lines.map((line) => `- ${line}\n`).join("")}`;
  return { summary, failures };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_REPOSITORY: repository = "", GITHUB_RUN_ID = "" } = process.env;
  const runUrl = `https://github.com/${repository}/actions/runs/${GITHUB_RUN_ID}`;
  const { summary, failures } = await fileNewModelIssue(callGhApi, { repository, runUrl });
  report(summary);
  if (failures.length > 0) {
    failRun(
      `${String(failures.length)} of ${String(SOURCES.length)} sources failed: ${failures.join("; ")}. The sources that answered were compared. Fix: if the next run fails too, correct the address or the pattern of that source in .github/capabilities/model-release/detect-models.ts. Removing the source is not a fix.`,
    );
  }
}
