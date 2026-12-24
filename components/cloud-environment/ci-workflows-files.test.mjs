import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { ciWorkflows, scratch } from "../../docs/conventions/ecosystem-test-helpers/checkouts.mjs";

const SETUP = "components/cloud-environment/setup.sh";
const RUN_INSTALLERS_WITH_LISTED_DOWNLOADS = `
MELODIC_SETUP_LIBONLY=1 source "$1"
LOG="$2/setup.log" HOOK_NPM_DIR="$2/npm" HOOK_BIN_DIR="$2/bin"
fetch_to() {
  [[ "$1" != "$CI_WORKFLOWS_RAW/"* ]] || printf '%s\\n' "\${1#"$CI_WORKFLOWS_RAW/"}"
  : >"$2"
}
fetch_printing_status() {
  printf 404
  return 22
}
timeout() { :; }
report_hook_tool() { :; }
install_ci_release_tools && install_registry_hook_tools
`;

function listDownloads() {
  const setup = path.join(import.meta.dirname, path.basename(SETUP));
  const script = ["-c", RUN_INSTALLERS_WITH_LISTED_DOWNLOADS, "bash", setup, scratch];
  return execFileSync("bash", script, { encoding: "utf8" }).split("\n").filter(Boolean);
}

test("every ci-workflows file that the cloud setup downloads exists", () => {
  const files = listDownloads();
  assert.ok(
    files.length > 0,
    `This test saw no download from ci-workflows in ${SETUP}. Fix: in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of components/cloud-environment/ci-workflows-files.test.mjs, name the functions of ${SETUP} that download and install the git hook tools as they are called now. If ${SETUP} downloads nothing from ci-workflows any more, delete this test. Not a fix: a list of files here.`,
  );
  const missing = files.filter((file) => !existsSync(path.join(ciWorkflows, file)));
  assert.deepEqual(
    missing,
    [],
    `${SETUP} downloads ${missing.join(", ")} from melodic-software/ci-workflows, which has no such file, so new cloud sessions lack the git hook tools that need it. Fix: in ${SETUP}, name the path as it is on ci-workflows main now. Not a fix: removing the download or the tool.`,
  );
});
