#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

export const REUSABLE_PATH = ".github/workflows/pr-automerge-dependabot.yml";
const INPUT = "publisher-allowlist";
const CONTRACT_KEY = `melodic-software/ci-workflows/${REUSABLE_PATH}`;
const SSOT_ACTION_MARKERS = [
  "$/.github/actions/automerge-dependabot",
  "./.github/actions/automerge-dependabot",
];
const SSOT_POLICY_MARKER = "components/dependabot-policy/policy.json";

export class LockstepError extends Error {
  constructor(message) {
    super(message);
    this.name = "LockstepError";
  }
}

export function requireContract(runnerPolicy) {
  if (!Object.hasOwn(runnerPolicy.approvedReusableWorkflowContracts ?? {}, CONTRACT_KEY)) {
    throw new LockstepError(
      `lockstep: expected a runner-policy contract for ${CONTRACT_KEY}, found none`,
    );
  }
}

function parseWorkflow(workflowText) {
  try {
    return parseYaml(workflowText);
  } catch (error) {
    throw new LockstepError(`drift: ${REUSABLE_PATH} is not valid YAML: ${error.message}`);
  }
}

function delegatesToSsotPolicy(workflow, workflowText) {
  if (workflowText.includes(SSOT_POLICY_MARKER)) {
    return true;
  }
  const jobs = workflow?.jobs;
  if (!jobs || typeof jobs !== "object") {
    return false;
  }
  return Object.values(jobs).some(
    (job) =>
      Array.isArray(job?.steps) &&
      job.steps.some(
        (step) =>
          typeof step?.uses === "string" &&
          SSOT_ACTION_MARKERS.some((marker) => step.uses.startsWith(marker)),
      ),
  );
}

export function extractPublisherAllowlist(workflowText) {
  const workflow = parseWorkflow(workflowText);
  const input = workflow?.on?.workflow_call?.inputs?.[INPUT];
  if (input === undefined) {
    return null;
  }
  if (!Object.hasOwn(input, "default")) {
    throw new LockstepError(`drift: expected a string ${INPUT} input default in ${REUSABLE_PATH}`);
  }
  const value = input.default;
  if (typeof value !== "string") {
    throw new LockstepError(`drift: expected a string ${INPUT} input default in ${REUSABLE_PATH}`);
  }
  if (value.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch (error) {
    throw new LockstepError(`drift: ${INPUT} default is not valid JSON: ${error.message}`);
  }
}

export function checkLockstep(dependabotPolicy, workflowText) {
  const workflow = parseWorkflow(workflowText);
  const actual = extractPublisherAllowlist(workflowText);
  if (actual === null) {
    if (!delegatesToSsotPolicy(workflow, workflowText)) {
      throw new LockstepError(
        `drift: ${REUSABLE_PATH} omits a static ${INPUT} default but does not delegate to ${SSOT_ACTION_MARKERS.join(" or ")} or read ${SSOT_POLICY_MARKER}`,
      );
    }
    return "ssot";
  }
  const legacyPublishers = dependabotPolicy?.autoMerge?.publishers;
  if (!legacyPublishers || typeof legacyPublishers !== "object") {
    throw new LockstepError(
      `drift: ${REUSABLE_PATH} still hardcodes ${INPUT} default ${JSON.stringify(actual)} instead of reading policy.json trustTiers`,
    );
  }
  const expected = Object.entries(legacyPublishers)
    .filter(([, entry]) => entry.tier === "auto")
    .map(([publisher]) => publisher);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new LockstepError(
      `drift: ${REUSABLE_PATH} ${INPUT} default ${JSON.stringify(actual)} != policy.json autoMerge.publishers tier auto ${JSON.stringify(expected)}`,
    );
  }
  return "legacy-allowlist";
}

async function fetchText(url) {
  const headers = { Accept: "application/vnd.github.raw+json" };
  const token = process.env.LOCKSTEP_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const attempts = 3;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) {
        return await response.text();
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
  throw new LockstepError(`fetch-error: ${url}: ${lastError.message}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const readJson = async (...segments) =>
    JSON.parse(await readFile(path.join(import.meta.dirname, ...segments), "utf8"));
  try {
    const dependabotPolicy = await readJson("policy.json");
    requireContract(await readJson("..", "runner-policy", "policy.json"));
    const workflowText = await fetchText(
      `https://api.github.com/repos/melodic-software/ci-workflows/contents/${REUSABLE_PATH}?ref=main`,
    );
    const mode = checkLockstep(dependabotPolicy, workflowText);
    process.stdout.write(
      `dependabot automerge lockstep: ${REUSABLE_PATH} at main validated (${mode})\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
