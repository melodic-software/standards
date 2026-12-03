#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const POLICY_PATH = path.join(HERE, "policy.json");
export const CONTRACT_PATH = path.join(ROOT, "components", "issue-body-contract", "contract.json");
export const OUTPUTS = {
  template: "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md",
  guide: "standards/process/filing-prs-and-issues.md",
};

export const NO_ISSUE_MARKER = "No related issue";
export const NON_CLOSING_MARKER = "Refs";

const STANDARDS_BLOB = "https://github.com/melodic-software/standards/blob/main";
const LOOP_LANE =
  "https://github.com/melodic-software/claude-code-plugins/blob/main/docs/contracts/loop-lane/README.md";

export function validateInputs(policy) {
  const errors = [];
  const { body } = policy;
  const guidance = Object.keys(body.sectionGuidance ?? {});
  if (JSON.stringify(guidance) !== JSON.stringify(body.requiredSections)) {
    errors.push(
      `policy.json body.sectionGuidance keys [${guidance.join(", ")}] must equal body.requiredSections [${body.requiredSections.join(", ")}] in order`,
    );
  }
  if (body.optionalSections !== undefined || body.optionalSectionGuidance !== undefined) {
    const optionalSections = body.optionalSections ?? [];
    const optionalGuidance = Object.keys(body.optionalSectionGuidance ?? {});
    if (JSON.stringify(optionalGuidance) !== JSON.stringify(optionalSections)) {
      errors.push(
        `policy.json body.optionalSectionGuidance keys [${optionalGuidance.join(", ")}] must equal body.optionalSections [${optionalSections.join(", ")}] in order`,
      );
    }
    const overlap = optionalSections.filter((section) => body.requiredSections.includes(section));
    if (overlap.length > 0) {
      errors.push(
        `policy.json body.optionalSections overlaps body.requiredSections: [${overlap.join(", ")}]`,
      );
    }
  }
  if (!body.noIssueMarkers.includes(NO_ISSUE_MARKER)) {
    errors.push(`policy.json body.noIssueMarkers no longer accepts "${NO_ISSUE_MARKER}"`);
  }
  if (!body.nonClosingMarkers.includes(NON_CLOSING_MARKER)) {
    errors.push(`policy.json body.nonClosingMarkers no longer accepts "${NON_CLOSING_MARKER}"`);
  }
  return errors;
}

function htmlComment(text) {
  return text.includes("\n") ? `<!--\n${text}\n-->` : `<!-- ${text} -->`;
}

function renderOptionalTemplateBlock(body) {
  const optionalSections = body.optionalSections ?? [];
  if (optionalSections.length === 0) {
    return "";
  }
  const entries = optionalSections
    .map((name) => `## ${name}\n${body.optionalSectionGuidance[name]}`)
    .join("\n\n");
  return `\n<!--\nOptional sections (uncomment and include only when applicable):\n\n${entries}\n-->\n`;
}

export function renderTemplate(policy) {
  const sections = policy.body.requiredSections
    .map((name) => `## ${name}\n\n${htmlComment(policy.body.sectionGuidance[name])}\n`)
    .join("\n");
  const briefingNote =
    policy.body.briefingMaxLines === undefined
      ? ""
      : `\nKeep the filled body concise (target <=${policy.body.briefingMaxLines} lines): lead with what changed and\ncommand-proof verification; link long logs instead of pasting them. Never start\na line with a bare \`#<n>\` reference at column 0 (git strips \`#\`-led lines as\ncomments in squash commit messages).\n`;
  const optionalBlock = renderOptionalTemplateBlock(policy.body);
  return `${policy.body.closingKeywords[0]} #

<!--
Complete the \`${policy.body.closingKeywords[0]} #\` line above with the issue number to auto-close it on
merge, one closing keyword per issue (cross-repo:
\`${policy.body.closingKeywords[0]} <owner>/<repo>#<issue-number>\`). Supported keywords are GitHub's:
https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue

If this PR closes no issue (an orphan PR: drift sweep, hotfix, refactor),
replace that line with the no-issue escape and its reason, as plain text:

${NO_ISSUE_MARKER}: <reason>

The reason is required. Write the escape without backticks: the gate masks
inline code spans before matching, so a backticked escape is invisible to it
and the PR draws the advisory \`needs-issue-linkage\` label anyway. The linkage
rule is advisory: the \`check-contract\` step inside \`CI Status\` leaves a comment and
the \`needs-issue-linkage\` label instead of failing. That step's output reports
the exact rule it applied and is authoritative over this comment.

Every \`##\` section below must be filled with real content. HTML comments like
this one are stripped before validation, so an untouched template is reported
as missing every section rather than passing vacuously.${briefingNote}-->

${sections}${optionalBlock}`;
}

function codeList(items, separator = ", ") {
  return items.map((item) => `\`${item}\``).join(separator);
}

function renderIssueType(type) {
  const fields = type.fields
    .map(
      (field) =>
        `- \`${field.heading}\` (${field.required ? "required" : "optional"}): ${field.description}`,
    )
    .join("\n");
  const form = type.form === null ? "" : ` Form: \`${type.form}\`.`;
  return `### ${type.name}\n\n${type.description}${form}\n\n${fields}\n`;
}

function renderTypeRow(type) {
  let flag = `\`--type ${type.nativeType}\``;
  if (type.form === null) flag = "set by its publisher";
  else if (type.nativeType === null) flag = "no `--type`: triage sets it";
  return `| ${type.name} | ${flag} | ${type.form === null ? "none" : `\`${type.form}\``} |`;
}

export function renderGuide(policy, contract) {
  const { title, body } = policy;
  const [first, ...others] = body.closingKeywords;
  const types = Object.values(contract.types);
  const levels = contract.headingLevels.map((level) => `\`${"#".repeat(level)} <heading>\``);
  const sections = body.requiredSections
    .map((name) => `### ${name}\n\n${body.sectionGuidance[name].replaceAll("\n", " ")}\n`)
    .join("\n");
  const optionalSectionsList = body.optionalSections ?? [];
  const optionalSectionsBlock =
    optionalSectionsList.length === 0
      ? ""
      : `Include these conditional sections only when they apply (omit unused headings rather than leaving them empty):\n\n${optionalSectionsList
          .map(
            (name) =>
              `- \`## ${name}\`: ${body.optionalSectionGuidance[name].replaceAll("\n", " ")}`,
          )
          .join("\n")}\n\n`;
  const briefingLine =
    body.briefingMaxLines === undefined
      ? ""
      : `Keep the pull request body as a concise briefing (target \`<=${body.briefingMaxLines}\` lines): lead with what changed and command-proof verification, link long logs rather than pasting them, and never start a line with a bare \`#<n>\` reference at column 0 (git strips \`#\`-led lines as comments in squash commit messages).\n\n`;
  return `# Filing pull requests and issues

<!-- Generated by components/pr-convention-policy/contract-docs.mjs from components/pr-convention-policy/policy.json and components/issue-body-contract/contract.json in melodic-software/standards. Edit those, run \`node components/pr-convention-policy/contract-docs.mjs write\`, and commit the result. -->

What a pull request and an issue in an organization repository must carry, for any agent or person
writing one, whatever tool, harness or model writes it. The rules are generated from the two
records that the gates and forms read:
[\`policy.json\`](${STANDARDS_BLOB}/components/pr-convention-policy/policy.json) for pull requests
and [\`contract.json\`](${STANDARDS_BLOB}/components/issue-body-contract/contract.json) for issues.
How labels, fields and triage work is the
[issue-tracker playbook](${STANDARDS_BLOB}/standards/process/issue-tracker.md)'s.

This guide is the organization default. Where a repository's own PR template, issue forms or
\`AGENTS.md\` differ from it, the repository's own wins, as GitHub already prefers a repository's
own template and forms over the organization's.

## Pull request title

Conventional Commits: \`<type>[(<scope>)]: <subject>\`, with \`!\` before the colon for a breaking
change. The type is one of ${codeList(title.allowedTypes)}. A scope is ${title.requireScope ? "required" : "optional"}. The
\`check-contract\` step inside the required \`CI Status\` check fails any other title, and fails a
pull request that carries the \`do-not-merge\` label.

## Pull request body

Open the body with one linkage line, written as plain text, never in backticks (the gate ignores
code spans):

- \`${first} #<issue>\` (or ${codeList(others, " or ")}) closes the issue on merge. Use one keyword
  per issue; across repositories, \`${first} <owner>/<repo>#<issue>\`.
- \`${NON_CLOSING_MARKER}: #<issue>\` links an issue without closing it. Never write a disclaimer such
  as "does not close #12": GitHub closes the issue anyway, and the gate reports it.
- \`${NO_ISSUE_MARKER}: <reason>\` when no issue applies. The reason is required.

${briefingLine}Then fill these sections, as \`## <name>\` headings in this order, each with real content. Their
guidance is the org PR template's:

${sections}
${optionalSectionsBlock}The body contract is advisory: a miss draws a comment and the \`needs-issue-linkage\` label instead
of a failed check, but it is expected. Draft from the repository's PR template, else the
\`melodic-software/.github\` default; \`gh pr create --body\` skips the template.

## Issues

Title an issue per [issue-tracker.md](https://github.com/melodic-software/standards/blob/main/standards/process/issue-tracker.md#issue-titles).
Set the Issue Type at filing: \`gh issue create --type <Type>\`.

| Kind | \`gh issue create\` | Issue form |
|---|---|---|
${types.map(renderTypeRow).join("\n")}

A new issue opens with its \`Work status\` field unset, which is the triage floor: no label marks
it. Never set a status such as \`agent-ready\` at filing, as a label or a field value; triage sets
it.

Write each field as a heading (${levels.join(" or ")}) followed by its answer — including automated
and bot-filed issues (never open a 0-heading issue body). A required heading is never left empty
or answered \`${contract.emptyAnswer}\`.

${types.map(renderIssueType).join("\n")}
## Routing labels

In repositories the automation lanes serve, three labels take an issue off the unattended path,
and each means one thing ([loop-lane convention](${LOOP_LANE}#when-work-stops-for-the-owner)):

- \`session-owned\`: a local session works the issue itself, so the lanes skip it. Apply it when
  you will do the work in your own session. It says who works the item, not whether a person is
  present.
- \`attended\`: the owner must be present for a manual step on external state an agent cannot
  safely run or test, such as a DNS change, a new key or secret, or an elevated pass. It asks no
  decision, and only the owner removes it.
- \`needs-human\`: an owner decision is needed, and only that: ownership is \`session-owned\`, a manual step \`attended\`.

Otherwise leave the issue to the automation lanes: file it with the fields above and no routing
label, and intake triage takes it from there.
`;
}

export function renderAll(policy, contract) {
  return {
    [OUTPUTS.template]: renderTemplate(policy),
    [OUTPUTS.guide]: renderGuide(policy, contract),
  };
}

export async function loadInputs() {
  return {
    policy: JSON.parse(await readFile(POLICY_PATH, "utf8")),
    contract: JSON.parse(await readFile(CONTRACT_PATH, "utf8")),
  };
}

export async function diffOutputs(expected, root = ROOT) {
  const drift = [];
  for (const [relative, text] of Object.entries(expected)) {
    let committed;
    try {
      committed = await readFile(path.join(root, relative), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      drift.push(`${relative}: missing`);
      continue;
    }
    if (committed !== text) drift.push(`${relative}: differs from what the records generate`);
  }
  return drift;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const mode = process.argv[2] ?? "check";
  const say = (stream, line) => stream.write(`${line}\n`);
  const { policy, contract } = await loadInputs();
  const errors = validateInputs(policy);
  if (errors.length > 0) {
    for (const error of errors) say(process.stderr, `contract-docs: ${error}`);
    process.exit(1);
  }
  const outputs = renderAll(policy, contract);
  if (mode === "write") {
    for (const [relative, text] of Object.entries(outputs)) {
      await writeFile(path.join(ROOT, relative), text);
    }
    say(process.stdout, `contract-docs: wrote ${Object.keys(outputs).length} files`);
  } else if (mode === "check") {
    const drift = await diffOutputs(outputs);
    if (drift.length > 0) {
      for (const line of drift) say(process.stderr, `drift: ${line}`);
      say(
        process.stderr,
        "Run `node components/pr-convention-policy/contract-docs.mjs write` and commit the result.",
      );
      process.exit(1);
    }
    say(process.stdout, "contract-docs: committed copies match policy.json and contract.json");
  } else {
    say(process.stderr, `usage: contract-docs.mjs [check|write], got ${mode}`);
    process.exit(2);
  }
}
