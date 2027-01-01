import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { ciWorkflows, scratch } from "#harness/checkouts.mjs";

const SETUP = "components/cloud-environment/setup.sh";
const THIS_TEST = "components/cloud-environment/ci-workflows-files.test.mjs";
const SETUP_FILE = path.join(import.meta.dirname, path.basename(SETUP));
const FAKE_PROGRAMS = {
  curl: `#!/usr/bin/env bash
url="\${*: -1}"
while [[ "$1" != --output ]]; do shift; done
version="\${url#*/download/v}"
printf '#!/bin/sh\\n[ "$*" != "version --short" ] || exec echo "%s"\\necho "%s"\\n' "\${version%%/*}" "$url" >"$2"
`,
  sha256sum: `#!/usr/bin/env bash
cat >/dev/null
echo "\${SHA256:-} -"
`,
  tar: `#!/usr/bin/env bash
install -D -m 0755 "$2" "$4/\${*: -1}"
`,
  uname: `#!/usr/bin/env bash
echo "$MACHINE"
`,
  unzip: `#!/usr/bin/env bash
install -D -m 0755 "$4" "$7/$5"
`,
};
const LIST_STARTED_SCRIPT = "printf 'run\\t%s\\n' \"$0\" >&3\n";
const RUN_INSTALLERS_WITH_LISTED_DOWNLOADS = `
MELODIC_SETUP_LIBONLY=1 source "$1"
LOG="$2/setup.log" HOOK_NPM_DIR="$2/npm" HOOK_BIN_DIR="$2/bin" CI_WORKFLOWS="$3" PATH="$4:$PATH" LIST_STARTED_SCRIPT="$5"
exec 3>&1
for reader in action_default action_env quoted_pin json_pin; do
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
  local url="\${URL:-}"
  [[ "\${RUNNER_ARCH:-}" != ARM64 ]] || url="\${URL_ARM64:-}"
  [[ -z "\${URL+set}" ]] || printf 'release\\t%s\\t%s\\n' "$BIN" "$url" >&3
  [[ "$2" == bash ]] || return 0
  local output status=0
  output="$(BASH_ENV="$LIST_STARTED_SCRIPT" "\${@:2}" 2>&1)" || status=$?
  printf 'exit\\t%s\\t%s\\t%s\\n' "\${BIN:-\${3##*/}}" "$status" "\${output##*$'\\n'}" >&3
  return "$status"
}
ln() { :; }
install_gh() { :; }
report_hook_tool() { [[ "$2" != "$NO_PINNED_BUILD" ]] || printf 'no-build\\t%s\\n' "$1" >&3; }
install_ci_release_tools && install_registry_hook_tools && install_psscriptanalyzer
`;
const fakePrograms = path.join(scratch, "programs");
mkdirSync(fakePrograms);
for (const [name, script] of Object.entries(FAKE_PROGRAMS)) {
  writeFileSync(path.join(fakePrograms, name), script, { mode: 0o755 });
}
const listStartedScript = path.join(scratch, "list-started-script.sh");
writeFileSync(listStartedScript, LIST_STARTED_SCRIPT);
const FOLDER_VARIABLE = /^(?<name>\w+)="\$CI_WORKFLOWS_RAW\/(?<folder>.+)"$/gmu;

function runInstallers(checkout, machine = "x86_64") {
  const script = [
    "-c",
    RUN_INSTALLERS_WITH_LISTED_DOWNLOADS,
    "bash",
    SETUP_FILE,
    scratch,
    checkout,
    fakePrograms,
    listStartedScript,
  ];
  const env = { ...process.env, MACHINE: machine };
  const { status, stdout, stderr } = spawnSync("bash", script, { encoding: "utf8", env });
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
  const exits = events
    .filter(([kind]) => kind === "exit")
    .map(([, tool, code, lastLine]) => ({ tool, code, lastLine }));
  const withoutBuild = events.filter(([kind]) => kind === "no-build").map(([, tool]) => tool);
  return { downloads, releases, exits, withoutBuild };
}

function hasContent(file) {
  return (statSync(path.join(ciWorkflows, file), { throwIfNoEntry: false })?.size ?? 0) > 0;
}

function holdsPinOf(tool, { file, pins }) {
  const isActionOfTool = [tool, `install-${tool}`].includes(path.basename(path.dirname(file)));
  return (
    isActionOfTool ||
    path.basename(file) === `${tool}-pin.json` ||
    pins.some(({ name }) => name === `${tool}-version` || name.toLowerCase() === `${tool}_version`)
  );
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

test("every ci-workflows installer that the cloud setup runs finds the scripts that it calls", () => {
  const { exits } = runInstallers(ciWorkflows);
  assert.ok(
    exits.length > 0,
    `This test did not see ${SETUP} run an installer from ci-workflows. Fix: if ${SETUP} starts them without \`timeout <seconds> bash\`, run them the new way in RUN_INSTALLERS_WITH_LISTED_DOWNLOADS of ${THIS_TEST}. Not a fix: removing this test.`,
  );
  const failed = exits.filter(({ code }) => code !== "0");
  assert.deepEqual(
    failed,
    [],
    `${SETUP} downloads single files of ci-workflows, and with only these files the installers for ${failed.map(({ tool }) => tool).join(", ")} fail, so new cloud sessions lack the tools. lastLine above names the cause. Fix: if a script calls another file that is not there, first make ${SETUP} download that file too and merge that, then change the script in ci-workflows. If an installer now uses a program that FAKE_PROGRAMS of ${THIS_TEST} does not replace, add it there. Not a fix: removing the tool or this test.`,
  );
});

test("an ARM machine gets the ARM build of every tool that has one", () => {
  const { downloads, releases, exits, withoutBuild } = runInstallers(ciWorkflows, "aarch64");
  const wrong = releases.filter(
    (release) => !/arm64|aarch64/u.test(release.url) || !hasPinnedUrl(release, downloads),
  );
  assert.deepEqual(
    wrong,
    [],
    `On an ARM machine ${SETUP} starts the installer for ${wrong.map(({ tool }) => tool).join(", ")} with a URL that is not the pinned ARM build, so cloud agents on ARM runners lack the tool. Fix: pass the ARM URL and SHA-256 that ci-workflows pins for the tool in URL_ARM64 and SHA256_ARM64. Not a fix: removing the tool.`,
  );
  const failed = exits.filter(({ code }) => code !== "0");
  assert.deepEqual(
    failed,
    [],
    `On an ARM machine the installers for ${failed.map(({ tool }) => tool).join(", ")} fail, so cloud agents on ARM runners lack the tools. lastLine above names the cause. Fix: pass the installer the ARM values that it asks for. Not a fix: removing the tool or this test.`,
  );
  assert.deepEqual(
    withoutBuild.toSorted(),
    ["selene", "stylua"],
    `The tools without a pinned ARM build changed. Fix: if ${SETUP} or ci-workflows lost the ARM pin of a tool, restore it; if a tool of this list has one now, remove the tool from this list. Not a fix: adding a tool that publishes an ARM build for Linux.`,
  );
});
