const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
export const ACTION_FILE_RE = /^\.github\/actions\/.+\/action\.ya?ml$/u;
const inFolder = (names) => new RegExp(`(?:^|/)(?:${names.join("|")})/`, "u");
const UNOWNED_FOLDERS = ["node_modules", "vendor", "testdata", "__snapshots__"];
export const LITERAL_SKIPPED_PATH_RE = inFolder(UNOWNED_FOLDERS);
export const SKIPPED_PATH_RE = inFolder([...UNOWNED_FOLDERS, "fixtures"]);
export const DEFAULT_CONFIG_PATH = "automation.json";
export const CONFIG_PROBE_ORDER = [DEFAULT_CONFIG_PATH, ".github/automation.json"];

export function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
}

export function isWorkflowFile(filePath) {
  return WORKFLOW_FILE_RE.test(filePath);
}

export function isWorkflowOrAction(filePath) {
  return WORKFLOW_FILE_RE.test(filePath) || ACTION_FILE_RE.test(filePath);
}
