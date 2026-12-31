#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { evidenceGuidance, validateEvidence } from "./evidence.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const POLICY_PATH = path.join(HERE, "policy.json");
export const CONTRACT_PATH = path.join(ROOT, "components", "issue-body-contract", "contract.json");
export const ISSUE_FIELDS_PATH = path.join(ROOT, "components", "issue-fields", "fields.json");
export const OUTPUTS = {
  template: "components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md",
  guide: "standards/process/filing-prs-and-issues.md",
};

export const NO_ISSUE_MARKER = "No related issue";
export const NON_CLOSING_MARKER = "Refs";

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
      "body.sectionGuidance",
      body.sectionGuidance,
      "body.requiredSections",
      body.requiredSections,
    ),
    ...keyMismatch(
      "body.optionalSectionGuidance",
      body.optionalSectionGuidance,
      "body.optionalSections",
      optionalSections,
    ),
  ];
  const overlap = optionalSections.filter((section) => body.requiredSections.includes(section));
  if (overlap.length > 0) {
    errors.push(
      `policy.json body.optionalSections overlaps body.requiredSections: [${overlap.join(", ")}]`,
    );
  }
  for (const [canonical, aliases] of Object.entries(body.sectionAliases ?? {})) {
    if (!body.requiredSections.includes(canonical)) {
      errors.push(
        `policy.json body.sectionAliases key "${canonical}" is not in body.requiredSections`,
      );
    }
    const colliding = aliases.filter(
      (alias) => body.requiredSections.includes(alias) || optionalSections.includes(alias),
    );
    if (colliding.length > 0) {
      errors.push(
        `policy.json body.sectionAliases.${canonical} overlaps declared sections: [${colliding.join(", ")}]`,
      );
    }
  }
  if (!body.noIssueMarkers.includes(NO_ISSUE_MARKER)) {
    errors.push(`policy.json body.noIssueMarkers no longer accepts "${NO_ISSUE_MARKER}"`);
  }
  if (!body.nonClosingMarkers.includes(NON_CLOSING_MARKER)) {
    errors.push(`policy.json body.nonClosingMarkers no longer accepts "${NON_CLOSING_MARKER}"`);
  }
  errors.push(...validateLifecycle(policy.lifecycle), ...validateEvidence(policy, contract));
  return errors;
}

function htmlComment(text) {
  return text.includes("\n") ? `<!--\n${text}\n-->` : `<!-- ${text} -->`;
}

function sectionGuidance(body, name, format) {
  const guidance = body.sectionGuidance[name];
  const aliases = body.sectionAliases?.[name];
  if (!aliases?.length) return guidance;

  const headings = aliases.map((alias) => `## ${alias}`);
  const noun = headings.length === 1 ? "alias" : "aliases";
  return format === "guide"
    ? `${guidance} Accepted heading ${noun}: ${codeList(headings)}.`
    : `${guidance} Accepted ${noun}: ${headings.join(", ")}.`;
}

function renderOptionalTemplateBlock(body) {
  const optionalSections = body.optionalSections ?? [];
  if (optionalSections.length === 0) {
    return "";
  }
  const entries = optionalSections
    .map((name) => `## ${name}: ${body.optionalSectionGuidance[name].replaceAll("\n", " ")}`)
    .join("\n");
  return `\n<!--\nOptional sections (uncomment and include only when applicable):\n${entries}\n-->\n`;
}

export function renderTemplate(policy) {
  const { body, evidence } = policy;
  const guidance = (name) => {
    const own = sectionGuidance(body, name, "template");
    return name === evidence.places.pullRequest.section
      ? `${own} ${evidenceGuidance(evidence, "pullRequest")}`
      : own;
  };
  const sections = body.requiredSections
    .map((name) => `## ${name}\n\n${htmlComment(guidance(name))}\n`)
    .join("\n");
  const briefing =
    body.briefingMaxLines === undefined ? "" : ` (target <=${body.briefingMaxLines} lines)`;
  const optionalBlock = renderOptionalTemplateBlock(body);
  return `<!--
Linkage (first line, plain text, no backticks):
${body.closingKeywords[0]} #<issue> | ${NON_CLOSING_MARKER}: #<issue> | ${NO_ISSUE_MARKER}: <reason>
Fill every ## section below${briefing}.
Full rules: ${STANDARDS_BLOB}/${OUTPUTS.guide}
-->

${sections}${optionalBlock}`;
}

function codeList(items, separator = ", ") {
  return items.map((item) => `\`${item}\``).join(separator);
}

const REQUIRED_FROM = {
  filing: "required when filing",
  ready: "required before work starts",
  never: "optional",
};

const EVIDENCE_LINK = "Where evidence goes: [Evidence](#evidence).";

function renderEvidenceSection({ places, wrongPlaces, exampleGuidance }) {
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

Never use another place:

${rules.join("\n")}

${exampleGuidance}
How large a file in Git may be: [Large files](${STANDARDS_BLOB}/components/max-file-lines/README.md#large-files).
`;
}

function renderIssueSection([key, section], types, evidenceKey) {
  const users = types.filter((type) => type.sections.includes(key));
  const usedBy =
    users.length === types.length ? "every type" : users.map((type) => type.name).join(", ");
  const folded = section.folded ? "; folded in a `<details>` block" : "";
  const evidence = key === evidenceKey ? ` ${EVIDENCE_LINK}` : "";
  return `- \`${section.heading}\` (${REQUIRED_FROM[section.requiredFrom]}; ${usedBy}${folded}): ${section.description}${evidence}`;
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
  const { title, body, evidence } = policy;
  const [first, ...others] = body.closingKeywords;
  const types = Object.values(contract.types);
  const levels = contract.headingLevels.map((level) => `\`${"#".repeat(level)} <heading>\``);
  const issueSections = Object.entries(contract.sections)
    .map((entry) => renderIssueSection(entry, types, evidence.places.issue.section))
    .join("\n");
  const workStatusSummary = renderWorkStatusSummary(issueFields);
  const sections = body.requiredSections
    .map((name) => {
      const guidance = sectionGuidance(body, name, "guide").replaceAll("\n", " ");
      const link = name === evidence.places.pullRequest.section ? ` ${EVIDENCE_LINK}` : "";
      return `### ${name}\n\n${guidance}${link}\n`;
    })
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
  const typeList = title.allowedTypes
    .map((type) => `- \`${type}\`: ${title.typeDescriptions[type]}`)
    .join("\n");
  const briefingLine =
    body.briefingMaxLines === undefined
      ? ""
      : `Keep the pull request body as a concise briefing (target \`<=${body.briefingMaxLines}\` lines, our own judgment): lead with what changed and command-proof verification.\n\n`;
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

## Pull request title

Conventional Commits: \`<type>[(<scope>)]: <subject>\`, with \`!\` before the colon for a breaking
change. A scope is ${title.requireScope ? "required" : "optional"}. The type is one of these:

${typeList}

The \`check-contract\` step inside the required \`CI Status\` check fails any other title, and
fails a pull request that carries the \`do-not-merge\` label.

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
${optionalSectionsBlock}The body contract is advisory: a miss draws a comment instead of a failed check, but it is
expected. Draft from the repository's PR template, else the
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
The sections, each defined once:

${issueSections}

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
- \`melodic-software/.github\` \`.github/PULL_REQUEST_TEMPLATE.md\` (synced from \`components/pr-convention-policy/PULL_REQUEST_TEMPLATE.md\`): links contributors and agents here for full PR rules.
- \`melodic-software/standards\` [\`standards/README.md\`](${STANDARDS_BLOB}/standards/README.md#standards-index), \`standards/process/agent-prompt-overrides.md\`, \`standards/process/issue-tracker.md\`, \`standards/engineering/naming.md\`, \`standards/engineering/deterministic-artifact-scaffolding.md\`, \`components/issue-body-contract/README.md\`, and \`components/pr-convention-policy/README.md\`.
`;
}

export function renderAll(policy, contract, issueFields) {
  return {
    [OUTPUTS.template]: renderTemplate(policy),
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
