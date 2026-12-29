#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import Ajv2020 from "ajv/dist/2020.js";
import { parse as parseYaml } from "yaml";

import { loadIssueFieldsManifest } from "../../components/issue-fields/fields.mjs";
import { listTrackedFiles } from "../../components/literal-ban-policy/check-literal-bans.mjs";

const ALLOWED_ISSUE_FILING_MAINTENANCE_WORKFLOWS = new Set([
  "maintenance-audit-fleet.yml",
  "maintenance-audit-scheduled-workflows.yml",
  "maintenance-bump-pinned-versions.yml",
  "maintenance-file-recurring-issues.yml",
  "maintenance-sync-standards.yml",
]);
const ALLOWED_SELF_CALLER_DELTAS = new Map([
  [
    "on-pull-request-review.yml",
    "Adds standards-specific pr-automerge-version-bump job for melodic-standards-sync[bot] (rendered by distribution/render-workflow-callers.mjs).",
  ],
  [
    "on-red-main-recovery.yml",
    "Keeps standards-local push/schedule auto close-cleared condition instead of the distributed skip-on-success caller.",
  ],
  [
    "on-telemetry-schedule.yml",
    "Runs daily telemetry schedule with explicit schedule-or-verified-dispatch guard locally instead of the weekly distributed default.",
  ],
]);
const ORG_KERNEL_REL = "standards/process/org-kernel.json";
const ORG_KERNEL_SCHEMA_REL = "standards/process/org-kernel.schema.json";
const ON_CALLER_FILENAME_PATTERN = /^on-.*\.yml$/;
const FILES_REVIEWS_READ_FROM_MAIN = ["REVIEW.md", "standards/review/policy-defaults.md"];
const INDEXED_STANDARDS_DIRS = ["engineering", "process"];
const ADR_FILENAME_PATTERN = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ADR_REQUIRED_HEADING = "Considered options";
const ADR_FORBIDDEN_STATUS_HEADING_PATTERN = /^status(?:\b|$)/i;
const ISSUE_CREATE_PATTERN = /\bgh\s+issue\s+create\b|\/repos\/[^/\s]+\/[^/\s]+\/issues\b/;
const STANDARDS_INDEX_ROW_PATTERN = /^\|\s*([a-z0-9-]+)\s*\|\s*[^|]+\|\s*([a-z0-9/._-]+\.md)\s*\|$/;
const GUIDANCE_INDEX_ROW_PATTERN =
  /^\|\s*([a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*\|\s*[^|]+\|\s*([a-z0-9/._-]+\.md)\s*\|$/;
const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const SEMVER_MENTION_PATTERN = /((?:@[a-z0-9_.-]+\/)?\b[a-z0-9_.-]+)@(\d+\.\d+\.\d+)\b/g;

function stripFencedCodeBlocks(markdown) {
  return markdown.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, "\n");
}

function stripFencedCodeAndInlineCode(markdown) {
  return stripFencedCodeBlocks(markdown).replace(/`[^`\n]+`/g, "");
}

async function listDirectoryEntries(directory) {
  if (!existsSync(directory)) {
    return [];
  }
  return readdir(directory, { withFileTypes: true });
}

function parseWorkflow(content) {
  try {
    return { workflow: parseYaml(content) };
  } catch (error) {
    return { problem: error.message.split("\n", 1)[0] };
  }
}

function grantsIssueWrite(workflow) {
  return [workflow, ...Object.values(workflow?.jobs ?? {})].some(
    (scope) => scope?.permissions === "write-all" || scope?.permissions?.issues === "write",
  );
}

export async function checkMaintenanceWorkflowIssuePolicy(root) {
  const workflowsDir = path.join(root, ".github", "workflows");
  const entries = await listDirectoryEntries(workflowsDir);
  const findings = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const isMaintenance =
      entry.name.startsWith("maintenance-") &&
      (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"));
    if (!isMaintenance || ALLOWED_ISSUE_FILING_MAINTENANCE_WORKFLOWS.has(entry.name)) {
      continue;
    }
    const rel = path.posix.join(".github/workflows", entry.name);
    const content = await readFile(path.join(workflowsDir, entry.name), "utf8");
    const { workflow, problem } = parseWorkflow(content);
    if (problem) {
      findings.push({
        rule: "maintenance-no-issue-filing",
        file: rel,
        message: `${rel} is not valid YAML, so its permissions cannot be read: ${problem} Fix: correct the YAML at that place. Not a fix: renaming the file, or adding it to the allowed list.`,
      });
      continue;
    }
    if (grantsIssueWrite(workflow) || ISSUE_CREATE_PATTERN.test(content)) {
      findings.push({
        rule: "maintenance-no-issue-filing",
        file: rel,
        message: `${rel} has "issues: write", "write-all" or an issue API call, but only these maintenance workflows may: ${[...ALLOWED_ISSUE_FILING_MAINTENANCE_WORKFLOWS].join(", ")}. Fix: grant only the scopes that the run needs, without issue writes, remove every issue API call, and let the run fail on drift. Not a fix: adding the file to the allowed list.`,
      });
    }
  }
  return findings;
}

async function isMissingOrEmpty(file) {
  return !existsSync(file) || (await readFile(file, "utf8")).trim() === "";
}

export async function checkFilesReviewsRead(root) {
  const findings = [];
  for (const file of FILES_REVIEWS_READ_FROM_MAIN) {
    if (await isMissingOrEmpty(path.join(root, file))) {
      findings.push({
        rule: "review-file-missing-or-empty",
        file,
        message: `${file} is missing or empty. The review jobs of ci-workflows read it from standards main, so reviews stop in every repository whose docs/conventions/source-control.yaml sets standards_repository to melodic-software/standards. Fix: restore the file with its content. To move or retire it, first change its readers in ci-workflows (.github/actions/collect-review-standards and packages/automation-core/src/capabilities/policy-cascade), then this check. A placeholder text is not a fix.`,
      });
    }
  }
  return findings;
}

function readStandardsIndex(text) {
  const findings = [];
  const seenSurfaces = new Set();
  const seenFiles = new Set();
  const indexedFiles = [];
  const rows = text
    .split(/\r?\n/)
    .map((line) => STANDARDS_INDEX_ROW_PATTERN.exec(line.trim()))
    .filter((match) => match !== null);
  for (const [, surface, relFile] of rows) {
    if (seenSurfaces.has(surface)) {
      findings.push({
        rule: "standards-index-duplicate-surface",
        file: "standards/README.md",
        message: `Duplicate standards index surface "${surface}".`,
      });
    }
    seenSurfaces.add(surface);
    if (seenFiles.has(relFile)) {
      findings.push({
        rule: "standards-index-duplicate-file",
        file: "standards/README.md",
        message: `Duplicate standards index file "${relFile}".`,
      });
    }
    seenFiles.add(relFile);
    indexedFiles.push(relFile);
  }
  return { findings, indexedFiles };
}

const isAbsoluteOrAnchorLink = (target) => /^(?:https?:\/\/|mailto:|#)/u.test(target);

async function indexedStandardFindings(standardsDir, relFile) {
  const absPath = path.join(standardsDir, relFile);
  const repoRel = path.posix.join("standards", relFile);
  if (!existsSync(absPath)) {
    return [
      {
        rule: "standards-index-missing-file",
        file: "standards/README.md",
        message: `Indexed standards file "${repoRel}" does not exist.`,
      },
    ];
  }
  const stripped = stripFencedCodeAndInlineCode(await readFile(absPath, "utf8"));
  return [...stripped.matchAll(MARKDOWN_LINK_PATTERN)]
    .filter(([, target]) => !isAbsoluteOrAnchorLink(target))
    .map(([, target]) => ({
      rule: "standards-index-relative-link",
      file: repoRel,
      message: `Indexed standard "${repoRel}" contains relative link "${target}"; indexed standards are read from main outside this tree and must use absolute URLs.`,
    }));
}

async function listIndexableStandards(standardsDir) {
  const files = [];
  for (const folder of INDEXED_STANDARDS_DIRS) {
    const entries = await listDirectoryEntries(path.join(standardsDir, folder));
    files.push(
      ...entries
        .filter(({ name }) => name.endsWith(".md") && name !== "README.md")
        .filter((entry) => entry.isFile())
        .map(({ name }) => path.posix.join(folder, name)),
    );
  }
  return files;
}

export async function checkStandardsIndexContract(root) {
  const standardsDir = path.join(root, "standards");
  const indexPath = path.join(standardsDir, "README.md");
  if (!existsSync(indexPath)) {
    return [];
  }
  const { findings, indexedFiles } = readStandardsIndex(await readFile(indexPath, "utf8"));
  for (const relFile of indexedFiles) {
    findings.push(...(await indexedStandardFindings(standardsDir, relFile)));
  }
  const unindexed = (await listIndexableStandards(standardsDir)).filter(
    (relFile) => !indexedFiles.includes(relFile),
  );
  for (const relFile of unindexed) {
    const repoRel = path.posix.join("standards", relFile);
    findings.push({
      rule: "standards-index-unindexed-file",
      file: repoRel,
      message: `Standards file "${repoRel}" is missing from the Standards index. Fix: add a row for "${relFile}" to the table in standards/README.md, and use only absolute URLs for the links in the page.`,
    });
  }
  return findings;
}

async function listMarkdownFilesRelative(directory, prefix = "") {
  const entries = await listDirectoryEntries(directory);
  const found = [];
  for (const entry of entries) {
    const rel = prefix === "" ? entry.name : path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await listMarkdownFilesRelative(path.join(directory, entry.name), rel)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      found.push(rel);
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

export async function checkGuidanceIndexContract(root) {
  const guidanceDir = path.join(root, "guidance");
  const indexPath = path.join(guidanceDir, "README.md");
  if (!existsSync(indexPath)) {
    return [];
  }
  const findings = [];
  const text = await readFile(indexPath, "utf8");
  const seenSurfaces = new Set();
  const seenFiles = new Set();

  for (const line of text.split(/\r?\n/)) {
    const match = GUIDANCE_INDEX_ROW_PATTERN.exec(line.trim());
    if (!match) {
      continue;
    }
    const [, surface, relFile] = match;
    if (seenSurfaces.has(surface)) {
      findings.push({
        rule: "guidance-index-duplicate-surface",
        file: "guidance/README.md",
        message: `Duplicate guidance index surface "${surface}".`,
      });
    }
    seenSurfaces.add(surface);

    if (seenFiles.has(relFile)) {
      findings.push({
        rule: "guidance-index-duplicate-file",
        file: "guidance/README.md",
        message: `Duplicate guidance index file "${relFile}".`,
      });
    }
    seenFiles.add(relFile);

    if (!existsSync(path.join(guidanceDir, relFile))) {
      findings.push({
        rule: "guidance-index-missing-file",
        file: "guidance/README.md",
        message: `Indexed guidance file "guidance/${relFile}" does not exist.`,
      });
    }
  }

  const markdownFiles = (await listMarkdownFilesRelative(guidanceDir)).filter(
    (rel) => rel !== "README.md",
  );
  for (const relFile of markdownFiles) {
    if (!seenFiles.has(relFile)) {
      findings.push({
        rule: "guidance-index-unindexed-file",
        file: path.posix.join("guidance", relFile),
        message: `Guidance file "guidance/${relFile}" is missing from guidance/README.md. Fix: add a row for it in guidance/README.md or remove the orphaned file.`,
      });
    }
  }
  return findings;
}

export async function checkAdrFormatContract(root) {
  const adrDir = path.join(root, "docs", "adr");
  const entries = await listDirectoryEntries(adrDir);
  const findings = [];
  const seenNumbers = new Map();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) {
      continue;
    }
    const rel = path.posix.join("docs/adr", entry.name);
    const nameMatch = ADR_FILENAME_PATTERN.exec(entry.name);
    if (!nameMatch) {
      findings.push({
        rule: "adr-filename",
        file: rel,
        message: `${rel} must match NNNN-kebab-case-title.md.`,
      });
      continue;
    }
    const adrNumber = nameMatch[1];
    if (seenNumbers.has(adrNumber)) {
      findings.push({
        rule: "adr-duplicate-number",
        file: rel,
        message: `${rel} reuses ADR number ${adrNumber} already used by ${seenNumbers.get(adrNumber)}.`,
      });
    } else {
      seenNumbers.set(adrNumber, rel);
    }

    const content = await readFile(path.join(adrDir, entry.name), "utf8");
    const stripped = stripFencedCodeBlocks(content);
    const lines = stripped.split(/\r?\n/);
    const h1 = lines.find((line) => line.startsWith("# "));
    if (!h1) {
      findings.push({
        rule: "adr-missing-h1",
        file: rel,
        message: `${rel} is missing a top-level H1 heading.`,
      });
    } else if (h1.includes(adrNumber)) {
      findings.push({
        rule: "adr-h1-repeats-number",
        file: rel,
        message: `${rel} H1 must not repeat ADR number ${adrNumber}.`,
      });
    }

    const h2Headings = lines
      .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1])
      .filter((heading) => heading !== undefined);
    if (!h2Headings.includes(ADR_REQUIRED_HEADING)) {
      findings.push({
        rule: "adr-missing-considered-options",
        file: rel,
        message: `${rel} is missing required "## ${ADR_REQUIRED_HEADING}" heading per standards/engineering/architecture-decision-records.md.`,
      });
    }
    if (h2Headings.some((heading) => ADR_FORBIDDEN_STATUS_HEADING_PATTERN.test(heading))) {
      findings.push({
        rule: "adr-forbidden-status-heading",
        file: rel,
        message: `${rel} must not contain a "## Status" heading; every ADR in docs/adr/ is in force and replaced records are deleted per standards/engineering/architecture-decision-records.md.`,
      });
    }
  }
  return findings;
}

async function listLockfileRoots(root, options) {
  const files = await listTrackedFiles(root, options);
  return files
    .filter((file) => path.posix.basename(file) === "package-lock.json")
    .map((file) => {
      const dir = path.posix.dirname(file);
      return dir === "." ? "/" : `/${dir}`;
    })
    .sort((a, b) => a.localeCompare(b));
}

function parseDependabotNpmDirectories(yamlText) {
  const parsed = parseYaml(yamlText);
  const updates = Array.isArray(parsed?.updates) ? parsed.updates : [];
  const directories = updates
    .filter((entry) => entry?.["package-ecosystem"] === "npm")
    .flatMap((entry) => [
      entry.directory,
      ...(Array.isArray(entry.directories) ? entry.directories : []),
    ]);
  return new Set(directories.filter((dir) => typeof dir === "string" && dir.length > 0));
}

export async function checkDependabotLockfileCoverage(root, { useGit = true } = {}) {
  const dependabotPath = path.join(root, ".github", "dependabot.yml");
  if (!existsSync(dependabotPath)) {
    return [];
  }
  const npmDirectories = parseDependabotNpmDirectories(await readFile(dependabotPath, "utf8"));
  const lockRoots = await listLockfileRoots(root, { useGit });
  const findings = [];

  for (const lockDir of lockRoots) {
    if (!npmDirectories.has(lockDir)) {
      findings.push({
        rule: "dependabot-missing-npm-root",
        file: ".github/dependabot.yml",
        message: `Lockfile root "${lockDir}" has no matching package-ecosystem: npm entry in .github/dependabot.yml.`,
      });
    }
  }
  return findings;
}

export async function checkComponentStructureAndPins(root) {
  const componentsDir = path.join(root, "components");
  const entries = await listDirectoryEntries(componentsDir);
  const findings = [];
  const componentDirs = entries.filter((entry) => entry.isDirectory());

  const checkReadmePresence = componentDirs.some((entry) =>
    existsSync(path.join(componentsDir, entry.name, "README.md")),
  );

  for (const entry of componentDirs) {
    const dirPath = path.join(componentsDir, entry.name);
    const readmePath = path.join(dirPath, "README.md");
    const readmeRel = path.posix.join("components", entry.name, "README.md");
    if (!existsSync(readmePath)) {
      if (checkReadmePresence) {
        findings.push({
          rule: "component-missing-readme",
          file: path.posix.join("components", entry.name),
          message: `Component directory components/${entry.name}/ is missing README.md.`,
        });
      }
      continue;
    }

    const pkgPath = path.join(dirPath, "package.json");
    if (!existsSync(pkgPath)) {
      continue;
    }
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const readmeText = await readFile(readmePath, "utf8");
    for (const [, pkgName, mentionedVersion] of readmeText.matchAll(SEMVER_MENTION_PATTERN)) {
      const actualVersion = deps[pkgName];
      if (actualVersion !== undefined && actualVersion !== mentionedVersion) {
        findings.push({
          rule: "component-readme-stale-pin",
          file: readmeRel,
          message: `${readmeRel} cites ${pkgName}@${mentionedVersion} but package.json pins ${actualVersion}; reference package.json instead of hardcoding versions.`,
        });
      }
    }
  }
  return findings;
}

export async function checkIssueFieldsContract(root) {
  const rel = "components/issue-fields/fields.json";
  const fieldsPath = path.join(root, rel);
  if (!existsSync(fieldsPath)) {
    return [];
  }
  try {
    await loadIssueFieldsManifest(fieldsPath);
    return [];
  } catch (error) {
    return [
      {
        rule: "issue-fields-manifest-invalid",
        file: rel,
        message: `${rel} failed validation: ${error.message}`,
      },
    ];
  }
}

export function renderOrgKernel({ rules }) {
  return rules.map((rule) => `- ${rule.label}: ${rule.text}\n`).join("");
}

export function renderOrgKernelReanchor({ rules }) {
  return rules
    .filter((rule) => rule.reanchor)
    .map((rule) => rule.reanchorText ?? rule.text)
    .join("; ");
}

async function isFileInside(root, target) {
  const relative = path.relative(root, path.resolve(root, target));
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return false;
  }
  try {
    return (await stat(path.join(root, relative))).isFile();
  } catch {
    return false;
  }
}

function orgKernelFinding(rule, message) {
  return { rule, file: ORG_KERNEL_REL, message: `${ORG_KERNEL_REL} ${message}` };
}

function checkOrgKernelBudget(kernel) {
  const markdown = renderOrgKernel(kernel);
  const { maxBytes, maxLines, reanchorMaxBytes } = kernel.budget;
  return [
    ["org-kernel-max-bytes", "rendered bytes", Buffer.byteLength(markdown), maxBytes],
    ["org-kernel-max-lines", "rendered lines", markdown.split("\n").length - 1, maxLines],
    [
      "org-kernel-reanchor-max-bytes",
      "reanchor bytes",
      Buffer.byteLength(renderOrgKernelReanchor(kernel)),
      reanchorMaxBytes,
    ],
  ]
    .filter(([, , actual, limit]) => actual > limit)
    .map(([rule, measure, actual, limit]) =>
      orgKernelFinding(
        rule,
        `has ${actual} ${measure}, over its budget of ${limit}. Fix: shorten or merge rules. Not a fix: raising the caps in ${ORG_KERNEL_SCHEMA_REL}.`,
      ),
    );
}

export async function checkOrgKernelContract(root) {
  const kernelPath = path.join(root, ORG_KERNEL_REL);
  const schemaPath = path.join(root, ORG_KERNEL_SCHEMA_REL);
  if (!existsSync(kernelPath) && !existsSync(schemaPath)) {
    return [];
  }
  let kernel;
  let validate;
  try {
    kernel = JSON.parse(await readFile(kernelPath, "utf8"));
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
  } catch (error) {
    return [orgKernelFinding("org-kernel-unreadable", `cannot be validated: ${error.message}`)];
  }
  if (!validate(kernel)) {
    return validate.errors.map(({ instancePath, message }) =>
      orgKernelFinding("org-kernel-schema", `${instancePath || "/"} ${message}.`),
    );
  }

  const findings = checkOrgKernelBudget(kernel);
  const ids = kernel.rules.map((rule) => rule.id);
  for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) {
    findings.push(orgKernelFinding("org-kernel-duplicate-rule", `repeats rule id "${id}".`));
  }
  for (const [name, target] of Object.entries(kernel.pointers)) {
    if (!(await isFileInside(root, target))) {
      findings.push(
        orgKernelFinding(
          "org-kernel-pointer",
          `pointers.${name} "${target}" is not a file in this repository.`,
        ),
      );
    }
  }
  return findings;
}

async function collectCanonicalCallers(root) {
  const componentsDir = path.join(root, "components");
  const componentEntries = await listDirectoryEntries(componentsDir);
  const canonicalByName = new Map();
  for (const dirEntry of componentEntries) {
    if (!dirEntry.isDirectory()) {
      continue;
    }
    const subEntries = await listDirectoryEntries(path.join(componentsDir, dirEntry.name));
    for (const fileEntry of subEntries) {
      if (fileEntry.isFile() && ON_CALLER_FILENAME_PATTERN.test(fileEntry.name)) {
        canonicalByName.set(
          fileEntry.name,
          path.posix.join("components", dirEntry.name, fileEntry.name),
        );
      }
    }
  }
  return canonicalByName;
}

async function compareCallerFile({ root, workflowsDir, fileName, canonicalRel, allowedDeltas }) {
  const localRel = path.posix.join(".github/workflows", fileName);
  const [localText, canonicalText] = await Promise.all([
    readFile(path.join(workflowsDir, fileName), "utf8"),
    readFile(path.join(root, canonicalRel), "utf8"),
  ]);
  const reason = allowedDeltas.get(fileName);
  if (localText === canonicalText) {
    return reason === undefined
      ? null
      : {
          rule: "self-caller-allowlist-stale",
          file: localRel,
          message: `${localRel} matches canonical ${canonicalRel} byte-for-byte; remove its stale entry from ALLOWED_SELF_CALLER_DELTAS.`,
        };
  }
  if (reason && reason.trim().length > 0) {
    return null;
  }
  return {
    rule: "self-caller-parity-drift",
    file: localRel,
    message: `${localRel} differs from canonical ${canonicalRel}. Fix: re-sync ${localRel} with ${canonicalRel} (via distribution/render-workflow-callers.mjs when rendered), or document a genuine standards-only delta in ALLOWED_SELF_CALLER_DELTAS.`,
  };
}

export async function checkSelfWorkflowCallerParity(
  root,
  { allowedDeltas = ALLOWED_SELF_CALLER_DELTAS } = {},
) {
  const canonicalByName = await collectCanonicalCallers(root);
  if (canonicalByName.size === 0) {
    return [];
  }
  const workflowsDir = path.join(root, ".github", "workflows");
  const workflowEntries = await listDirectoryEntries(workflowsDir);
  const matchedCallers = workflowEntries
    .filter((entry) => entry.isFile() && canonicalByName.has(entry.name))
    .map((entry) => entry.name);

  const findings = [];
  for (const fileName of matchedCallers) {
    const finding = await compareCallerFile({
      root,
      workflowsDir,
      fileName,
      canonicalRel: canonicalByName.get(fileName),
      allowedDeltas,
    });
    if (finding) {
      findings.push(finding);
    }
  }
  const seenLocal = new Set(matchedCallers);
  for (const fileName of allowedDeltas.keys()) {
    if (!seenLocal.has(fileName)) {
      findings.push({
        rule: "self-caller-allowlist-stale",
        file: path.posix.join(".github/workflows", fileName),
        message: `ALLOWED_SELF_CALLER_DELTAS entry "${fileName}" does not match a local caller with a canonical component counterpart.`,
      });
    }
  }
  return findings;
}

export async function scanRepoContracts({ root, useGit = true }) {
  const groups = await Promise.all([
    checkMaintenanceWorkflowIssuePolicy(root),
    checkFilesReviewsRead(root),
    checkStandardsIndexContract(root),
    checkGuidanceIndexContract(root),
    checkAdrFormatContract(root),
    checkDependabotLockfileCoverage(root, { useGit }),
    checkComponentStructureAndPins(root),
    checkIssueFieldsContract(root),
    checkOrgKernelContract(root),
    checkSelfWorkflowCallerParity(root),
  ]);
  return groups.flat();
}

export function parseArguments(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      root: { default: ".", type: "string" },
      json: { default: false, type: "boolean" },
    },
    strict: true,
  });
  if (values.root.trim().length === 0) {
    throw new Error("--root must be a non-empty path");
  }
  return { root: path.resolve(values.root), json: values.json };
}

async function main() {
  try {
    const { root, json } = parseArguments(process.argv.slice(2));
    const findings = await scanRepoContracts({ root });
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: findings.length === 0, findings }, null, 2)}\n`);
    } else if (findings.length === 0) {
      process.stdout.write("repo-contracts: 0 findings.\n");
    } else {
      for (const item of findings) {
        process.stderr.write(`${item.file}: ${item.rule}: ${item.message}\n`);
      }
    }
    if (findings.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`repo-contracts: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
