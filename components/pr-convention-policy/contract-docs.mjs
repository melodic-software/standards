#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sectionDescription, sectionHeading } from "../issue-body-contract/issue-body.mts";
import { renderLines, renderTemplateComment } from "../issue-body-contract/template-lines.mjs";
import { validateEvidence } from "./evidence.mjs";
import { missingTexts, POLICY_PATH } from "./states.mts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const CONTRACT_PATH = path.join(ROOT, "components", "issue-body-contract", "contract.json");
export const ISSUE_FIELDS_PATH = path.join(ROOT, "components", "issue-fields", "fields.json");
export const OUTPUTS = {
  template: "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md",
  guide: "standards/process/filing-prs-and-issues.md",
};

const STANDARDS_BLOB = "https://github.com/melodic-software/standards/blob/main";
const OWNER_STOPS =
  "https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md#owner-stop-contract";

function keyMismatch(textsPath, texts, namesPath, names) {
  const keys = Object.keys(texts ?? {});
  return JSON.stringify(keys) === JSON.stringify(names)
    ? []
    : [
        `policy.json ${textsPath} keys [${keys.join(", ")}] must equal ${namesPath} [${names.join(", ")}] in order`,
      ];
}

const repeated = (values) => values.filter((value, index) => values.indexOf(value) !== index);

function validateSectionIds({ sectionIds, requiredSections, optionalSections = [] }) {
  const headings = Object.values(sectionIds ?? {});
  const sections = [...requiredSections, ...optionalSections];
  return JSON.stringify(headings) === JSON.stringify(sections)
    ? []
    : [
        `policy.json body.sectionIds headings [${headings.join(", ")}] must equal body.requiredSections and body.optionalSections [${sections.join(", ")}] in order`,
      ];
}

function validateLines(name, lines, allowedMissing) {
  const at = `policy.json body.sectionLines["${name}"]`;
  const unnamed = lines.filter(({ id, label }) => label && !id);
  const undefinedStates = lines.filter(
    ({ missing }) => missing !== undefined && !allowedMissing.includes(missing),
  );
  return [
    ...unnamed.map(({ label }) => `${at} line "${label}" has no id`),
    ...repeated(lines.flatMap(({ id }) => id ?? [])).map((id) => `${at} repeats the id ${id}`),
    ...undefinedStates.map(
      ({ missing }) => `${at} missing "${missing}" must be one of ${allowedMissing.join(", ")}`,
    ),
  ];
}

const validateStates = (states) =>
  ["id", "text"].flatMap((field) =>
    repeated(states.map((state) => state[field])).map(
      (value) => `policy.json states repeats the ${field} ${value}`,
    ),
  );

function validateOptionalLifecycleChecks(lifecycle) {
  const checks = [
    [
      lifecycle.prePrParity,
      (v) => Array.isArray(v.sources) && v.sources.length > 0 && Boolean(v.guidance),
      "policy.json lifecycle.prePrParity must declare non-empty sources and guidance",
    ],
    [
      lifecycle.reviewBarrier,
      (v) => Boolean(v.guidance),
      "policy.json lifecycle.reviewBarrier must declare guidance",
    ],
    [
      lifecycle.heuristicGuardBaseline,
      (v) => Boolean(v.guidance),
      "policy.json lifecycle.heuristicGuardBaseline must declare guidance",
    ],
    [
      lifecycle.convergenceCircuitBreaker,
      (v) => Boolean(v.configKey && v.guidance),
      "policy.json lifecycle.convergenceCircuitBreaker must declare configKey and guidance",
    ],
    [
      lifecycle.capabilityStates,
      (v) => Array.isArray(v.states) && v.states.length === 4 && Boolean(v.guidance),
      "policy.json lifecycle.capabilityStates must declare 4 states and guidance",
    ],
  ];
  return checks
    .filter(([val, isValid]) => val !== undefined && !isValid(val))
    .map(([, , msg]) => msg);
}

function validateLifecycle(lifecycle) {
  if (lifecycle === undefined) return [];
  const errors = [];
  const { holdAtCreation, mergeQueuePushGuard } = lifecycle;
  if (!holdAtCreation?.guidance || !Array.isArray(holdAtCreation.fallbackHoldLabels)) {
    errors.push(
      "policy.json lifecycle.holdAtCreation must declare fallbackHoldLabels and guidance",
    );
  }
  if (!mergeQueuePushGuard?.field || !mergeQueuePushGuard?.guidance) {
    errors.push("policy.json lifecycle.mergeQueuePushGuard must declare field and guidance");
  }
  errors.push(...validateOptionalLifecycleChecks(lifecycle));
  return errors;
}

export function validateInputs(policy, contract) {
  const { title, body } = policy;
  const optionalSections = body.optionalSections ?? [];
  const errors = [
    ...keyMismatch(
      "title.typeDescriptions",
      title.typeDescriptions,
      "title.allowedTypes",
      title.allowedTypes,
    ),
    ...keyMismatch(
      "body.sectionLines",
      body.sectionLines,
      "body.requiredSections and body.optionalSections",
      [...body.requiredSections, ...optionalSections],
    ),
    ...validateSectionIds(body),
    ...validateStates(policy.states),
    ...Object.entries(body.sectionLines).flatMap(([name, lines]) =>
      validateLines(name, lines, missingTexts(policy.states)),
    ),
  ];
  const overlap = optionalSections.filter((section) => body.requiredSections.includes(section));
  if (overlap.length > 0) {
    errors.push(
      `policy.json body.optionalSections overlaps body.requiredSections: [${overlap.join(", ")}]`,
    );
  }
  errors.push(...validateLifecycle(policy.lifecycle), ...validateEvidence(policy, contract));
  return errors;
}

export function renderTemplate(policy, contract) {
  const sections = Object.entries(policy.body.sectionLines).map(
    ([name, lines]) => `## ${name}\n\n${renderLines(lines)}`,
  );
  const closing = renderLines([{ description: policy.body.closingGuidance }]);
  return `${[renderTemplateComment(contract.templateComment), ...sections, closing].join("\n\n")}\n`;
}

function codeList(items, separator = ", ") {
  return items.map((item) => `\`${item}\``).join(separator);
}

const REQUIRED_FROM = {
  filing: "required when filing",
  ready: "required before work starts",
  never: "optional",
};

function renderGuideLine({ label, description, missing }) {
  return [label && `**${label}:**`, description, missing && `If it is missing: "${missing}".`]
    .filter(Boolean)
    .join(" ");
}

const quotedChoice = (words) =>
  new Intl.ListFormat("en-GB", { type: "disjunction" }).format(words.map((word) => `"${word}"`));

const EVIDENCE_LINK = "Where evidence goes: [Evidence](#evidence).";

function renderEvidenceSection({ places, wrongPlaces, exampleGuidance, hostedPreview }) {
  const rows = Object.values(places).map(
    ({ subject, place, command, imageCommand }) =>
      `| ${subject} | ${place} | \`${command}\` | \`${imageCommand}\` |`,
  );
  const rules = wrongPlaces.map(
    ({ rule, patterns }) => `- ${patterns ? "**Refused by `gh preflight`:** " : ""}${rule}`,
  );
  return `## Evidence

Evidence lets others see for themselves that a result is true: images, videos, reports and long logs.
It has one place:

| For | Place | Command | A single image in the text itself |
|---|---|---|---|
${rows.join("\n")}

${hostedPreview.rule}
This publishes an attached HTML page and attaches the link: \`${hostedPreview.command}\`.
${hostedPreview.availability}
${hostedPreview.lifetime}

Never use another place:

${rules.join("\n")}

${exampleGuidance}
How large a file in Git may be: [Large files](${STANDARDS_BLOB}/components/max-file-lines/README.md#large-files).
`;
}

function renderIssueSection([key, section], contract, evidenceKey) {
  const types = Object.entries(contract.types);
  const users = types.filter(([, type]) => type.sections.includes(key));
  const usedBy =
    users.length === types.length ? "every type" : users.map(([, { name }]) => name).join(", ");
  const folded = section.folded
    ? "; a `<details>` block with this name as its `<summary>`, without a heading"
    : "";
  const evidence = key === evidenceKey ? ` ${EVIDENCE_LINK}` : "";
  const text = renderGuideLine({ ...section, description: sectionDescription(section, contract) });
  const typeTexts = section.descriptions
    ? users.map(([type, { name }]) => `${name}: ${sectionDescription(section, contract, type)}`)
    : [];
  const lines = [...typeTexts, ...(section.lines ?? []).map(renderGuideLine)]
    .map((line) => `\n  - ${line}`)
    .join("");
  return `- \`${section.heading}\` (${REQUIRED_FROM[section.requiredFrom]}; ${usedBy}${folded}):${text && ` ${text}`}${evidence}${lines}`;
}

function renderActionRequired(contract) {
  const { heading, description, lines } = contract.comments.actionRequired;
  const labels = lines.map((line) => `\n  - ${renderGuideLine(line)}`).join("");
  const decision = lines.find(({ id }) => id === "decision");
  return `### ${heading}

What a person must decide or do stands in one pinned comment on the issue, not in its text:

- \`${heading}\`: ${description}${labels}

One item looks like this:

\`\`\`markdown
- [ ] @person **${decision.label}:** question. Recommended: answer.
\`\`\`

The person is mentioned in the item and assigned to the issue. Afterwards the answer goes into the
section \`${sectionHeading("decision-log", contract)}\`, and the comment is unpinned.
`;
}

function renderTypeRow(type) {
  return `| ${type.name} | ${type.about} | \`${type.template}\` | \`${type.nativeType}\` |`;
}

function renderLifecycleSection(policy) {
  const { lifecycle } = policy;
  if (lifecycle === undefined) {
    return "";
  }
  const bullets = [
    `- **Hold at creation time:** ${lifecycle.holdAtCreation.guidance}`,
    `- **Check merge queue before pushing:** ${lifecycle.mergeQueuePushGuard.guidance}`,
  ];
  if (lifecycle.prePrParity !== undefined) {
    bullets.push(`- **Where tests run:** ${lifecycle.prePrParity.guidance}`);
  }
  if (lifecycle.reviewBarrier !== undefined) {
    bullets.push(`- **Synchronized reviewer barrier:** ${lifecycle.reviewBarrier.guidance}`);
  }
  if (lifecycle.heuristicGuardBaseline !== undefined) {
    bullets.push(
      `- **Round-1 allowlist-first baseline:** ${lifecycle.heuristicGuardBaseline.guidance}`,
    );
  }
  if (lifecycle.convergenceCircuitBreaker !== undefined) {
    bullets.push(
      `- **Review convergence circuit-breaker:** ${lifecycle.convergenceCircuitBreaker.guidance}`,
    );
  }
  if (lifecycle.capabilityStates !== undefined) {
    bullets.push(`- **Capability-based PR lifecycle:** ${lifecycle.capabilityStates.guidance}`);
  }
  return `\n## Pull request lifecycle\n\n${bullets.join("\n")}\n`;
}

function renderWorkStatusSummary(issueFields) {
  const workStatusField = issueFields?.fields?.find((field) => field.name === "Work status");
  if (!workStatusField) {
    return "";
  }
  const names = codeList(workStatusField.options.map((option) => option.name));
  return `\nThe canonical \`Work status\` values (SSOT: [\`fields.json\`](${STANDARDS_BLOB}/components/issue-fields/fields.json)) are ${names}. For the two-stage intake and admission funnel and direct owner fast-path rules, see [issue-tracker.md](${STANDARDS_BLOB}/standards/process/issue-tracker.md#axis-2-trusted-lane-admission-and-holds-work-status).\n`;
}

export function renderGuide(policy, contract, issueFields) {
  const { title, body, evidence, states, refusedWords } = policy;
  const [first, ...others] = body.closingKeywords;
  const types = Object.values(contract.types);
  const levels = contract.headingLevels.map((level) => `\`${"#".repeat(level)} <heading>\``);
  const issueSections = Object.entries(contract.sections)
    .map((entry) => renderIssueSection(entry, contract, evidence.places.issue.section))
    .join("\n");
  const workStatusSummary = renderWorkStatusSummary(issueFields);
  const renderSections = (names) =>
    names
      .map((name) => {
        const lines = body.sectionLines[name].map((line) => `- ${renderGuideLine(line)}\n`);
        const link = name === evidence.places.pullRequest.section ? `\n${EVIDENCE_LINK}\n` : "";
        return `### ${name}\n\n${lines.join("")}${link}`;
      })
      .join("\n");
  const optionalSections = body.optionalSections?.length
    ? `\nThese sections are optional. Delete one that does not apply, with its heading:\n\n${renderSections(body.optionalSections)}`
    : "";
  const typeList = title.allowedTypes
    .map((type) => `- \`${type}\`: ${title.typeDescriptions[type]}`)
    .join("\n");
  const briefingLine =
    body.briefingMaxLines === undefined
      ? ""
      : `Keep the pull request body as a concise briefing (target \`<=${body.briefingMaxLines}\` lines, our own judgment): lead with what changed and why.\n\n`;
  return `# Filing pull requests and issues

<!-- Generated by components/pr-convention-policy/contract-docs.mjs from components/pr-convention-policy/policy.json, components/issue-body-contract/contract.json, and components/issue-fields/fields.json in melodic-software/standards. Edit those, run \`node components/pr-convention-policy/contract-docs.mjs write\`, and commit the result. -->

What a pull request and an issue in an organization repository must carry, for any agent or person
writing one, whatever tool, harness or model writes it. The rules are generated from the three
records that the gates, templates, and issue-field checks read:
[\`policy.json\`](${STANDARDS_BLOB}/components/pr-convention-policy/policy.json) for pull requests,
[\`contract.json\`](${STANDARDS_BLOB}/components/issue-body-contract/contract.json) for issue bodies,
and [\`fields.json\`](${STANDARDS_BLOB}/components/issue-fields/fields.json) for organization issue
types and fields.
How labels, fields and triage work is the
[issue-tracker playbook](${STANDARDS_BLOB}/standards/process/issue-tracker.md)'s.

This guide is the organization default. Where a repository's own PR template, issue templates or
\`AGENTS.md\` differ from it, the repository's own wins, as GitHub already prefers a repository's
own templates over the organization's.

## Missing or open content

These words mean the same in every pull request and issue. Write one only where the comment in the
template names it:

${states.map(({ text, meaning }) => `- **${text}**: ${meaning}`).join("\n")}

Delete a line or section whose content will never exist, or is missing while its comment gives no
state; whoever has the content later adds it back in the same place. Never write
${quotedChoice(refusedWords)}.

## Pull request fields

Who sets each field of a pull request, and what it is for. Fields that nobody sets stay empty.
More about [labels](#routing-labels), [artifacts](#evidence) and the
[queue](#pull-request-lifecycle).

| Field of a pull request | Set by | Purpose |
| --- | --- | --- |
| Title, text | Author | Become the commit message |
| Base | Author | \`main\` |
| Draft | Author | Not ready |
| Development | "Closes #1" in the text | Closes the issue |
| Assignee | Review program | Waits for this person |
| Review, threads | Review program | Findings at their lines |
| Artifacts | Programs | Evidence |
| Auto-merge | Author or program | Merge when ready |
| Queue, status, branch deletion, subscriptions | GitHub | Automatic |
| Branch name | Author | Free; programs keep their prefixes |
| Reviewers, teams, projects, milestone, lock | Nobody | Empty |

## Pull request title

Conventional Commits: \`<type>[(<scope>)]: <subject>\`, with \`!\` before the colon for a breaking
change. A scope is ${title.requireScope ? "required" : "optional"}. The type is one of these:

${typeList}

The \`check-contract\` step inside the required \`CI Status\` check fails any other title, and
fails a pull request that carries the \`do-not-merge\` label.

## Pull request body

${briefingLine}Fill these sections, as \`## <name>\` headings in this order, each with real content. Their
guidance is the org PR template's:

${renderSections(body.requiredSections)}${optionalSections}
After the sections, end the body with the issues that it closes: no heading, as plain text, never
in backticks (the gate ignores code spans):

- ${body.closingGuidance}
- ${codeList(others, " and ")} work like \`${first}\`. Use one keyword per issue; across repositories,
  \`${first} <owner>/<repo>#<issue>\`.
- Never write a disclaimer such as "does not close #12": GitHub closes the issue anyway, and the
  gate reports it.

A miss fails the check \`PR Check Contract\`. Draft from the repository's PR template, else the
\`melodic-software/.github\` default; \`gh pr create --body\` skips the template.
${renderLifecycleSection(policy)}
${renderEvidenceSection(evidence)}
## Issues

Title an issue per [issue-tracker.md](${STANDARDS_BLOB}/standards/process/issue-tracker.md#issue-titles).
Set the Issue Type at filing: the \`type\` of the template.

| Kind | Use it for | Template | Issue Type |
|---|---|---|---|
${types.map(renderTypeRow).join("\n")}

To file an issue:

1. Get the native templates of the target repository. This also returns the organization's
   templates for a repository without its own:

   \`\`\`sh
   gh api graphql -f query='{repository(owner:"OWNER",name:"REPO"){issueTemplates{name body}}}'
   \`\`\`

2. Fill the template of its kind. Keep each heading as written (${levels.join(" or ")}) and write
   the answer below it. Delete an optional section that you do not use. Automated and bot-filed
   issues follow the same template.
3. Check the filled text and create the issue with \`gh preflight issue create --type <${Object.keys(contract.types).join("|")}>\`.

A new issue opens with its \`Work status\` field unset, which is the triage floor: no label marks
it. Never set a status such as \`agent-ready\` at filing, as a label or a field value; triage sets
it.
${workStatusSummary}
After filing, only the owner changes \`${sectionHeading("summary", contract)}\` and \`${sectionHeading("motivation", contract)}\` of a
feature or a task.

The sections, each defined once:

${issueSections}

${renderActionRequired(contract)}
## Routing labels

In repositories the automation lanes serve, workflow lifecycle and human-action holds on issues
live exclusively in the organization \`Work status\` issue field (\`needs-owner-decision\`,
\`needs-reporter-info\`, \`needs-human\`) with no mirror label. Three routing and pull-request hold
labels remain, and each means one thing (see the [owner stop contract](${OWNER_STOPS}) for when work stops for the owner):

- \`session-owned\`: a local session or swarm is actively driving the issue or pull request, so
  the automation lanes skip it. Apply it at planning or grilling entry on tracked issues and on
  actively driven session or swarm pull requests, and clear it on handoff back to the lanes. It
  says who works the item, not whether a person is present.
- \`needs-human\` (pull requests only): pull requests carry no issue fields, so this label holds a
  pull request when the owner must act, and only that: ownership is \`session-owned\`. On
  issues, set \`Work status\` instead; \`needs-human\` there also covers a manual step only the
  owner can do.
- \`needs-session\` (pull requests only): a \`pr-unblock\` stop that a local session builder takes
  when the lane cannot make the required change (such as a lockfile or interactive environment
  fix). It is not an owner stop.

Otherwise leave the issue to the automation lanes: file it with the sections above and no routing
label, and intake triage takes it from there.

## Named readers

- \`melodic-software/standards\` \`components/pr-convention-policy/contract-docs.mjs\` (\`npm run lint:contract-docs\`): generates this file from \`components/pr-convention-policy/policy.json\`, \`components/issue-body-contract/contract.json\`, and \`components/issue-fields/fields.json\`.
- \`melodic-software/.github\` \`.github/PULL_REQUEST_TEMPLATE.md\` (synced from \`components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md\`): generated by the same script from the same records.
- \`melodic-software/standards\` [\`standards/README.md\`](${STANDARDS_BLOB}/standards/README.md#standards-index), \`standards/process/agent-prompt-overrides.md\`, \`standards/process/issue-tracker.md\`, \`standards/engineering/deterministic-artifact-scaffolding.md\`, \`components/issue-body-contract/README.md\`, and \`components/pr-convention-policy/README.md\`.
`;
}

export function renderAll(policy, contract, issueFields) {
  return {
    [OUTPUTS.template]: renderTemplate(policy, contract),
    [OUTPUTS.guide]: renderGuide(policy, contract, issueFields),
  };
}

export async function loadInputs() {
  return {
    policy: JSON.parse(await readFile(POLICY_PATH, "utf8")),
    contract: JSON.parse(await readFile(CONTRACT_PATH, "utf8")),
    issueFields: JSON.parse(await readFile(ISSUE_FIELDS_PATH, "utf8")),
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
  const { policy, contract, issueFields } = await loadInputs();
  const errors = validateInputs(policy, contract);
  if (errors.length > 0) {
    for (const error of errors) say(process.stderr, `contract-docs: ${error}`);
    process.exit(1);
  }
  const outputs = renderAll(policy, contract, issueFields);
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
