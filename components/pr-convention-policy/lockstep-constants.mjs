export const API_BASE = "https://api.github.com/repos/melodic-software";
export const contentsUrl = (repo, ref, filePath) =>
  `${API_BASE}/${repo}/contents/${filePath}?ref=${ref}`;

export const COMPOSITE_DIRECTORY = ".github/actions/pr-require-checks/check-contract";
export const FACTORY_CHECKS_WORKFLOW = ".github/workflows/factory-checks.yml";
export const REPORT_DIRECTORY = ".github/actions/pr-require-checks/report-ci-status";
export const REUSABLE_PATH = ".github/workflows/pr-issue-linkage.yml";

export const COPY_SOURCES = {
  hookValidator: contentsUrl(
    "claude-code-plugins",
    "main",
    "plugins/source-control/hooks/pr-linkage-validator.sh",
  ),
  orgTemplate: contentsUrl(".github", "main", ".github/PULL_REQUEST_TEMPLATE.md"),
};

export const CONSUMER_REPOSITORIES = [
  ".github",
  "azure-iac",
  "ci-runner",
  "ci-workflows",
  "claude-code-account-rotation",
  "claude-code-plugins",
  "claude-code-proxy",
  "dotfiles",
  "github-iac",
  "knowledge-corpus",
  "medley",
  "provisioning",
  "songwriting",
  "standards",
];

export const WORKFLOW_SCAN_PRIORITY = [
  "pr-require-checks.yml",
  "factory-checks.yml",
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
