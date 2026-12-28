import { readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml } from "yaml";

const ORGANIZATION = "melodic-software";
const ORGANIZATION_PREFIX = `${ORGANIZATION}/`;
const SELF_REPOSITORY = "standards";
const PR_CHECK_CONTRACT_COMPONENTS = [
  "pr-check-contract-caller",
  "pr-check-contract-hosted-caller",
];
const DEFAULT_SYNC_MANIFEST_PATH = path.resolve(
  import.meta.dirname,
  "../../distribution/sync-manifest.yml",
);

export const API_BASE = `https://api.github.com/repos/${ORGANIZATION}`;
export const contentsUrl = (repo, ref, filePath) =>
  `${API_BASE}/${repo}/contents/${filePath}?ref=${ref}`;

export const COMPOSITE_DIRECTORY = ".github/actions/pr-require-checks/check-contract";
export const REPORT_DIRECTORY = ".github/actions/pr-require-checks/report-ci-status";
export const PR_CONTRACT_DIRECTORY = ".github/actions/pr-require-checks/check-pr-contract";

export const COPY_SOURCES = {
  orgTemplate: contentsUrl(".github", "main", ".github/PULL_REQUEST_TEMPLATE.md"),
};

export function deriveConsumerRepositories(manifestPath = DEFAULT_SYNC_MANIFEST_PATH) {
  const parsed = parseYaml(readFileSync(manifestPath, "utf8"));
  const targets = parsed?.targets;
  if (targets === null || typeof targets !== "object" || Array.isArray(targets)) {
    throw new Error(`sync-manifest at ${manifestPath} is missing a targets mapping`);
  }
  const repos = new Set([SELF_REPOSITORY]);
  for (const [slug, config] of Object.entries(targets)) {
    if (!slug.startsWith(ORGANIZATION_PREFIX) || config === null || typeof config !== "object") {
      continue;
    }
    const managed = Array.isArray(config.managed) ? config.managed : [];
    const locallyOwned =
      config["locally-owned"] !== null && typeof config["locally-owned"] === "object"
        ? config["locally-owned"]
        : {};
    if (
      PR_CHECK_CONTRACT_COMPONENTS.some(
        (component) => managed.includes(component) || Object.hasOwn(locallyOwned, component),
      )
    ) {
      repos.add(slug.slice(ORGANIZATION_PREFIX.length));
    }
  }
  return Object.freeze([...repos].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const CONSUMER_REPOSITORIES = deriveConsumerRepositories();

export const WORKFLOW_SCAN_PRIORITY = [
  "pr-require-checks.yml",
  "pr-check-contract.yml",
  "ci.yml",
  "ci-status.yml",
];

export const MODES = ["copies", "pins"];

export class DriftError extends Error {
  constructor(message) {
    super(message);
    this.name = "DriftError";
  }
}

export class FetchError extends Error {
  constructor(message) {
    super(message);
    this.name = "FetchError";
  }
}

export function collect(errors, fn) {
  try {
    fn();
  } catch (error) {
    if (!(error instanceof DriftError)) {
      throw error;
    }
    if (!errors.includes(error.message)) {
      errors.push(error.message);
    }
  }
}
