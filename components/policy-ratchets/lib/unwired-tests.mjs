import { posix } from "node:path";

import {
  isWorkflowOrAction,
  SKIPPED_PATH_RE,
} from "../../literal-ban-policy/lib/repository-paths.mjs";
import { DEFAULT_RATCHETS } from "./defaults.mjs";
import { TEST_FILE_PATTERNS } from "./test-files.mjs";
import { findRunTests } from "./test-runners.mjs";
import { resolveSeverity } from "./workflow-yaml.mjs";

const RULE = "unwired-test";
const WORKFLOW_PREFIX = ".github/workflows/";
const LEFTHOOK_FILES = new Set(["lefthook.yml", "lefthook.yaml", ".lefthook/repository.yml"]);
const SCRIPT_TEST_RE = /(?:^|\/)[^/]+\.test\.(?:sh|bash|ps1|py)$/u;
const TEST_FILE_RES = [...Object.values(TEST_FILE_PATTERNS), SCRIPT_TEST_RE];

function matchesAny(path, globs) {
  return globs.some((glob) => posix.matchesGlob(path, glob));
}

export function evaluateUnwiredTests(files, settings = {}) {
  const {
    unwiredTests: level,
    testRunnerFiles,
    testFileGlobs,
    unwiredTestExceptions: exceptions,
  } = { ...DEFAULT_RATCHETS, ...settings };
  const paths = files.map((file) => file.path);
  if (level === "off" || !paths.some((path) => path.startsWith(WORKFLOW_PREFIX))) return [];

  const isTest = (path) =>
    !SKIPPED_PATH_RE.test(path) &&
    (TEST_FILE_RES.some((pattern) => pattern.test(path)) || matchesAny(path, testFileGlobs));
  const tests = paths.filter(isTest);
  const run = findRunTests({
    files,
    tests,
    runners: paths.filter((path) => isWorkflowOrAction(path) || LEFTHOOK_FILES.has(path)),
    listedRunners: paths.filter((path) => matchesAny(path, testRunnerFiles)),
  });
  return tests
    .filter((test) => !run.has(test) && !Object.hasOwn(exceptions, test))
    .map((file) => ({
      rule: RULE,
      severity: resolveSeverity(level),
      file,
      actual: 1,
      limit: 0,
      message:
        "no workflow, composite action or Lefthook job runs this test, directly or through a script or test that one of them runs. Fix: name the file, or a glob for its test name such as dir/*.test.sh, in a workflow step or in a script that a step runs. If a runner already finds it in a way that this check cannot read, keep the test and name it or its glob in the code of that runner; where the runner is no script, as with a Makefile, pass the name or glob to it in the workflow step that starts it. Delete it only if nothing needs it. Not a fix: a comment that names the file, a step that only prints the name or gives it to a runner that does not use it, a file name that no longer counts as a test, or an entry in unwiredTestExceptions.",
    }));
}
