#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { parse as parseYaml } from "yaml";

const ALLOWED_ISSUE_FILING_MAINTENANCE_WORKFLOWS = new Set([
  "maintenance-audit-fleet.yml",
  "maintenance-audit-scheduled-workflows.yml",
]);
const FILES_REVIEWS_READ_FROM_MAIN = ["REVIEW.md", "standards/review/policy-defaults.md"];
const ADR_FILENAME_PATTERN = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ISSUE_WRITE_PATTERN = /^\s*issues\s*:\s*write\b/m;
const ISSUE_CREATE_PATTERN = /\bgh\s+issue\s+create\b|\/repos\/[^/\s]+\/[^/\s]+\/issues\b/;
const STANDARDS_INDEX_ROW_PATTERN = /^\|\s*([a-z0-9-]+)\s*\|\s*[^|]+\|\s*([a-z0-9/._-]+\.md)\s*\|$/;
const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\(([^)\s]+)\)/g;
const TEST_FILE_PATTERN = /(?:^|\/)(?:[^/]+\.test\.[^/.]+|test_[^/]+\.py)$/;
const FIXTURE_PATH_PATTERN = /(?:^|\/)fixtures\//;
const COMMAND_SEPARATOR_PATTERN = /[\s"'`,;()[\]]+/;
const SEMVER_MENTION_PATTERN = /\b([a-z0-9_.-]+)@(\d+\.\d+\.\d+)\b/g;

function stripFencedCodeAndInlineCode(markdown) {
  const withoutFences = markdown.replace(
    /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g,
    "\n",
  );
  return withoutFences.replace(/`[^`\n]+`/g, "");
}

async function listDirectoryEntries(directory) {
  if (!existsSync(directory)) {
    return [];
  }
  return readdir(directory, { withFileTypes: true });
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
    if (ISSUE_WRITE_PATTERN.test(content) || ISSUE_CREATE_PATTERN.test(content)) {
      findings.push({
        rule: "maintenance-no-issue-filing",
        file: rel,
        message: `${rel} must fail on drift without filing GitHub issues (only ${[...ALLOWED_ISSUE_FILING_MAINTENANCE_WORKFLOWS].join(" and ")} may file issues).`,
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

export async function checkStandardsIndexContract(root) {
  const standardsDir = path.join(root, "standards");
  const indexPath = path.join(standardsDir, "README.md");
  if (!existsSync(indexPath)) {
    return [];
  }
  const findings = [];
  const text = await readFile(indexPath, "utf8");
  const lines = text.split(/\r?\n/);
  const seenSurfaces = new Set();
  const seenFiles = new Set();
  const indexedFiles = [];

  for (const line of lines) {
    const match = STANDARDS_INDEX_ROW_PATTERN.exec(line.trim());
    if (!match) {
      continue;
    }
    const [, surface, relFile] = match;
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

  for (const relFile of indexedFiles) {
    const absPath = path.join(standardsDir, relFile);
    const repoRel = path.posix.join("standards", relFile);
    if (!existsSync(absPath)) {
      findings.push({
        rule: "standards-index-missing-file",
        file: "standards/README.md",
        message: `Indexed standards file "${repoRel}" does not exist.`,
      });
      continue;
    }
    const stripped = stripFencedCodeAndInlineCode(await readFile(absPath, "utf8"));
    MARKDOWN_LINK_PATTERN.lastIndex = 0;
    let linkMatch = MARKDOWN_LINK_PATTERN.exec(stripped);
    while (linkMatch !== null) {
      const target = linkMatch[1];
      const isAllowedTarget =
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("#");
      if (!isAllowedTarget) {
        findings.push({
          rule: "standards-index-relative-link",
          file: repoRel,
          message: `Indexed standard "${repoRel}" contains relative link "${target}"; indexed standards are read from main outside this tree and must use absolute URLs.`,
        });
      }
      linkMatch = MARKDOWN_LINK_PATTERN.exec(stripped);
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
    const lines = content.split(/\r?\n/);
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
  }
  return findings;
}

async function listRepoFiles(root, { useGit = true } = {}) {
  if (useGit) {
    try {
      const stdout = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8" });
      return stdout.split("\0").filter(Boolean);
    } catch {
      return walkRepoFiles(root);
    }
  }
  return walkRepoFiles(root);
}

async function walkRepoFiles(root) {
  const results = [];
  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules") {
        continue;
      }
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  await walk(root);
  return results;
}

async function listLockfileRoots(root, options) {
  const files = await listRepoFiles(root, options);
  return files
    .filter((file) => path.posix.basename(file) === "package-lock.json")
    .map((file) => {
      const dir = path.posix.dirname(file);
      return dir === "." ? "/" : `/${dir}`;
    })
    .sort((a, b) => a.localeCompare(b));
}

function parseDependabotNpmDirectories(yamlText) {
  const directories = new Set();
  const parsed = parseYaml(yamlText);
  const updates = Array.isArray(parsed?.updates) ? parsed.updates : [];

  for (const entry of updates) {
    if (!entry || typeof entry !== "object" || entry["package-ecosystem"] !== "npm") {
      continue;
    }
    if (typeof entry.directory === "string" && entry.directory.length > 0) {
      directories.add(entry.directory);
    }
    if (Array.isArray(entry.directories)) {
      for (const dir of entry.directories) {
        if (typeof dir === "string" && dir.length > 0) {
          directories.add(dir);
        }
      }
    }
  }
  return directories;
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

  const readmeCount = componentDirs.filter((entry) =>
    existsSync(path.join(componentsDir, entry.name, "README.md")),
  ).length;
  const checkReadmePresence = readmeCount > 0;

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
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const readmeText = await readFile(readmePath, "utf8");
    SEMVER_MENTION_PATTERN.lastIndex = 0;
    let match = SEMVER_MENTION_PATTERN.exec(readmeText);
    while (match !== null) {
      const [, pkgName, mentionedVersion] = match;
      const actualVersion = deps[pkgName];
      if (actualVersion !== undefined && actualVersion !== mentionedVersion) {
        findings.push({
          rule: "component-readme-stale-pin",
          file: readmeRel,
          message: `${readmeRel} cites ${pkgName}@${mentionedVersion} but package.json pins ${actualVersion}; reference package.json instead of hardcoding versions.`,
        });
      }
      match = SEMVER_MENTION_PATTERN.exec(readmeText);
    }
  }
  return findings;
}

function collectRunCommands(node) {
  if (Array.isArray(node)) {
    return node.flatMap(collectRunCommands);
  }
  if (!node || typeof node !== "object") {
    return [];
  }
  return Object.entries(node).flatMap(([key, value]) =>
    key === "run" && typeof value === "string" ? [value] : collectRunCommands(value),
  );
}

async function readWorkflowCommands(root, files) {
  const workflows = files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file));
  const documents = await Promise.all(
    workflows.map(async (file) => parseYaml(await readFile(path.join(root, file), "utf8"))),
  );
  return documents.flatMap(collectRunCommands);
}

async function readPackageScripts(root) {
  const packagePath = path.join(root, "package.json");
  if (!existsSync(packagePath)) {
    return new Map();
  }
  const { scripts = {} } = JSON.parse(await readFile(packagePath, "utf8"));
  return new Map(Object.entries(scripts));
}

function splitCommand(command) {
  const tokens = command
    .split(COMMAND_SEPARATOR_PATTERN)
    .filter(Boolean)
    .map((token) => token.replace(/^\.\//, ""));
  const discovered = tokens.flatMap((token, index) =>
    token === "discover" && tokens[index + 1] === "-s" && tokens[index + 3] === "-p"
      ? [path.posix.join(tokens[index + 2], tokens[index + 4] ?? "")]
      : [],
  );
  return [...tokens, ...discovered];
}

async function collectReachedTokens(root, files) {
  const scripts = await readPackageScripts(root);
  const capabilities = new Set(
    files.filter(
      (file) => file.startsWith(".github/capabilities/") && !TEST_FILE_PATTERN.test(file),
    ),
  );
  const pending = await readWorkflowCommands(root, files);
  const reached = new Set();

  while (pending.length > 0) {
    for (const token of splitCommand(pending.pop())) {
      if (reached.has(token)) {
        continue;
      }
      reached.add(token);
      if (scripts.has(token)) {
        pending.push(scripts.get(token));
      } else if (capabilities.has(token)) {
        pending.push(await readFile(path.join(root, token), "utf8"));
      }
    }
  }
  return reached;
}

export async function checkTestWiring(root, { useGit = true } = {}) {
  const files = await listRepoFiles(root, { useGit });
  const reached = await collectReachedTokens(root, files);
  const globs = [...reached].filter((token) => token.includes("*") && token.includes("/"));

  return files
    .filter((file) => TEST_FILE_PATTERN.test(file) && !FIXTURE_PATH_PATTERN.test(file))
    .filter(
      (file) => !reached.has(file) && !globs.some((glob) => path.posix.matchesGlob(file, glob)),
    )
    .map((file) => ({
      rule: "test-file-not-run",
      file,
      message: `No workflow runs ${file}. Add it to a workflow step, a CI lane in .github/capabilities, or a package.json script that one of them runs.`,
    }));
}

export async function scanRepoContracts({ root, useGit = true }) {
  const groups = await Promise.all([
    checkMaintenanceWorkflowIssuePolicy(root),
    checkFilesReviewsRead(root),
    checkStandardsIndexContract(root),
    checkAdrFormatContract(root),
    checkDependabotLockfileCoverage(root, { useGit }),
    checkComponentStructureAndPins(root),
    checkTestWiring(root, { useGit }),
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
