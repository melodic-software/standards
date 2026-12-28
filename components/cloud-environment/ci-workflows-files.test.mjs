import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { ciWorkflows, scratch } from "../../docs/conventions/ecosystem-test-helpers/checkouts.mjs";

const SETUP = "components/cloud-environment/setup.sh";
const THIS_TEST = "components/cloud-environment/ci-workflows-files.test.mjs";
const SETUP_FILE = path.join(import.meta.dirname, path.basename(SETUP));
const RUN_INSTALLERS_WITH_LISTED_DOWNLOADS = `
MELODIC_SETUP_LIBONLY=1 source "$1"
LOG="$2/setup.log" HOOK_NPM_DIR="$2/npm" HOOK_BIN_DIR="$2/bin" CI_WORKFLOWS="$3"
exec 3>&1
for reader in action_default quoted_pin; do
  eval "original_$(declare -f "$reader")" || exit
  eval "$reader() { list_read original_$reader \\"\\$@\\"; }"
done
list_read() {
  local value
  value="$("$@")"
  printf 'read\\t%s\\t%s\\t%s\\n' "$2" "$3" "$value" >&3
  printf '%s\\n' "$value"
}
fetch_to() {
  : >"$2"
  [[ "$1" == "$CI_WORKFLOWS_RAW/"* ]] || return 0
  local file="\${1#"$CI_WORKFLOWS_RAW/"}"
  printf 'download\\t%s\\t%s\\n' "$2" "$file" >&3
  [[ ! -f "$CI_WORKFLOWS/$file" ]] || cp "$CI_WORKFLOWS/$file" "$2"
}
fetch_printing_status() {
  if [[ -f "$CI_WORKFLOWS/\${1#"$CI_WORKFLOWS_RAW/"}" ]]; then
    fetch_to "$@"
    printf 200
  else
    printf 404
    return 22
  fi
}
timeout() {
  printf 'run\\t%s\\n' "$@" >&3
  [[ -z "\${URL+set}" ]] || printf 'release\\t%s\\t%s\\n' "$BIN" "$URL" >&3
}
ln() { :; }
report_hook_tool() { :; }
install_ci_release_tools && install_registry_hook_tools
`;
const FOLDER_VARIABLE = /^(?<name>\w+)="\$CI_WORKFLOWS_RAW\/(?<folder>.+)"$/gmu;

function runInstallers(checkout) {
  const script = [
    "-c",
    RUN_INSTALLERS_WITH_LISTED_DOWNLOADS,
    "bash",
    SETUP_FILE,
    scratch,
    checkout,
  ];
  const { status, stdout, stderr } = spawnSync("bash", script, { encoding: "utf8" });
  assert.equal(
    status,
    0,
    `The install functions of ${SETUP} did not run here, so its downloads from ci-workflows are unchecked:\n${stderr}Fix: if ${SETUP} renamed a function or variable that this test uses, write the new name everywhere in ${THIS_TEST}; otherwise repair ${SETUP}. Not a fix: removing the call.`,
  );
  const events = stdout.split("\n").map((line) => line.split("\t"));
  const about = (kind, copy) => events.filter((event) => event[0] === kind && event[1] === copy);
  const downloads = events
    .filter(([kind]) => kind === "download")
    .map(([, copy, file]) => ({
      file,
      isRun: about("run", copy).length > 0,
      pins: about("read", copy).map(([, , name, value]) => ({ name, value })),
    }));
  const releases = events
    .filter(([kind]) => kind === "release")
    .map(([, tool, url]) => ({ tool, url }));
  return { downloads, releases };
}

function hasContent(file) {
  return (statSync(path.join(ciWorkflows, file), { throwIfNoEntry: false })?.size ?? 0) > 0;
}

function holdsPinOf(tool, { file, pins }) {
  const isActionOfTool = path.basename(path.dirname(file)) === tool;
  return isActionOfTool || pins.some(({ name }) => name === `${tool}-version`);
}

function hasPinnedUrl({ tool, url }, downloads) {
  const { pins = [] } = downloads.find((download) => holdsPinOf(tool, download)) ?? {};
  return /^https:\/\/\S+$/u.test(url) && pins.some(({ value }) => value && url.includes(value));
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
  const emptyCheckout = scratch;
  const seen = runInstallers(emptyCheckout).downloads;
  const unseen = listNamedFiles().filter(
    (named) => !seen.some(({ file }) => path.matchesGlob(file, named)),
  );
  assert.ok(
    seen.length > 0 && unseen.length === 0,
    `This test did not see ${SETUP} download ${unseen.join(", ") || "any file"} from ci-workflows, so a move there would go unnoticed. Fix: in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of ${THIS_TEST}, call every function of ${SETUP} that downloads from ci-workflows, replace the functions that fetch, and use the names that ${SETUP} has now. If ${SETUP} downloads nothing from ci-workflows any more, delete this test. Not a fix: a list of files here.`,
  );
  const missing = runInstallers(ciWorkflows)
    .downloads.map(({ file }) => file)
    .filter((file) => !hasContent(file));
  assert.deepEqual(
    missing,
    [],
    `${SETUP} downloads ${missing.join(", ")} from ci-workflows main, but in the checkout ${ciWorkflows} that is missing or empty. Without it, new cloud sessions lack git hook tools. Fix: if main has the content, update that checkout to main; otherwise name in ${SETUP} the path as it is on main now. Not a fix: removing the download or the tool.`,
  );
});

test("the cloud setup reads a version from every ci-workflows file that pins one", () => {
  const { downloads, releases } = runInstallers(ciWorkflows);
  const present = downloads.filter(({ file }) => hasContent(file));
  const unused = present.filter(({ isRun, pins }) => !isRun && pins.length === 0);
  assert.deepEqual(
    unused.map(({ file }) => file),
    [],
    `This test did not see ${SETUP} read a version from these ci-workflows files, or run them, so a lost version there would go unnoticed. Fix: if ${SETUP} reads them with a new function, add it to the reader loop in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of ${THIS_TEST}; if it does not use them, remove the download. Not a fix: a list of files here.`,
  );
  const unreadable = present.flatMap(({ file, pins }) =>
    pins.filter(({ value }) => !value).map(({ name }) => `${name} in ${file}`),
  );
  assert.deepEqual(
    unreadable,
    [],
    `${SETUP} finds no value for ${unreadable.join(", ")} of the ci-workflows checkout ${ciWorkflows}. It reads the text of the file, so the value must stand there itself: a re-export or a renamed constant leaves new cloud sessions without the tool. Fix: if ci-workflows main has the value there, update that checkout to main; otherwise name in ${SETUP} the file and the name that hold it on main now. Not a fix: removing the download or the tool, or writing the version into ${SETUP}.`,
  );
  const absent = downloads.filter(({ file }) => !hasContent(file));
  const unpinned = releases
    .filter(({ tool }) => !absent.some((download) => holdsPinOf(tool, download)))
    .filter((release) => !hasPinnedUrl(release, downloads));
  assert.deepEqual(
    unpinned,
    [],
    `${SETUP} starts the installer for ${unpinned.map(({ tool }) => tool).join(", ")} with a URL that is empty, incomplete or without the version that it read for that tool from an action.yml in the ci-workflows checkout ${ciWorkflows}, so new cloud sessions lack the tool. Fix: if ci-workflows main has the URL in the form that ${SETUP} reads, update that checkout to main; otherwise change ${SETUP} so that it reads the URL as it stands on main now. If ${SETUP} reads the version with a new function, add it to the reader loop in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of ${THIS_TEST}. Not a fix: removing the tool, or writing the URL into ${SETUP}.`,
  );
});
