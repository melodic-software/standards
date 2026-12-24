import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { ciWorkflows, scratch } from "../../docs/conventions/ecosystem-test-helpers/checkouts.mjs";

const SETUP = "components/cloud-environment/setup.sh";
const THIS_TEST = "components/cloud-environment/ci-workflows-files.test.mjs";
const SETUP_FILE = path.join(import.meta.dirname, path.basename(SETUP));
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
const FOLDER_VARIABLE = /^(?<name>\w+)="\$CI_WORKFLOWS_RAW\/(?<folder>.+)"$/gmu;

function listDownloads() {
  const script = ["-c", RUN_INSTALLERS_WITH_LISTED_DOWNLOADS, "bash", SETUP_FILE, scratch];
  const { status, stdout, stderr } = spawnSync("bash", script, { encoding: "utf8" });
  assert.equal(
    status,
    0,
    `The install functions of ${SETUP} did not run here, so its downloads from ci-workflows are unchecked:\n${stderr}Fix: if ${SETUP} renamed a function or variable that this test uses, write the new name everywhere in ${THIS_TEST}; otherwise repair ${SETUP}. Not a fix: removing the call.`,
  );
  return stdout.split("\n").filter(Boolean);
}

function listNamedFiles() {
  const setup = readFileSync(SETUP_FILE, "utf8").replaceAll(/\$\{(\w+)\}/gu, "$$$1");
  const withFullPaths = [...setup.matchAll(FOLDER_VARIABLE)].reduce(
    (text, { groups }) =>
      text.replaceAll(`$${groups.name}/`, `$CI_WORKFLOWS_RAW/${groups.folder}/`),
    setup.replaceAll(FOLDER_VARIABLE, ""),
  );
  return [...withFullPaths.matchAll(/\$CI_WORKFLOWS_RAW\/(?<file>[^"\s]+)/gu)].map(({ groups }) =>
    groups.file.replaceAll(/\$\w+/gu, "*"),
  );
}

test("every ci-workflows file that the cloud setup downloads exists", () => {
  const files = listDownloads();
  const unseen = listNamedFiles().filter(
    (named) => !files.some((file) => path.matchesGlob(file, named)),
  );
  assert.ok(
    files.length > 0 && unseen.length === 0,
    `This test did not see ${SETUP} download ${unseen.join(", ") || "any file"} from ci-workflows, so a move there would go unnoticed. Fix: in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of ${THIS_TEST}, call every function of ${SETUP} that downloads from ci-workflows, replace the functions that fetch, and use the names that ${SETUP} has now. If ${SETUP} checks what it fetched, let the replacement write what it accepts. If ${SETUP} downloads nothing from ci-workflows any more, delete this test. Not a fix: a list of files here.`,
  );
  const missing = files.filter((file) => !existsSync(path.join(ciWorkflows, file)));
  assert.deepEqual(
    missing,
    [],
    `${SETUP} downloads ${missing.join(", ")} from ci-workflows main, but the checkout ${ciWorkflows} has no such file. Without it, new cloud sessions lack git hook tools. Fix: if main has the file, update that checkout to main; otherwise name in ${SETUP} the path as it is on main now. Not a fix: removing the download or the tool.`,
  );
});
