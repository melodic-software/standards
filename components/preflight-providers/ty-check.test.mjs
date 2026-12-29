import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { writeFiles } from "../policy-ratchets/test-repository.mjs";
import { findPinFile, installCommand } from "./python-packages.mjs";
import { runTyCheck } from "./ty-check.mjs";

const INSTALLER = ".github/actions/check-static-analysis/tools/pinned-packages.mjs";
const PINS = "pkg/requirements.txt";
const PACKAGE_IMPORT = "Cannot resolve imported module `pygments.token`";
const RELATIVE_IMPORT = "Cannot resolve imported module `.missing`";
const TYPE_ERROR = 'Object of type `Literal["no"]` is not assignable to `int`';
const DOWNLOAD_FAILED = "uv could not install them";

const FAKE_TY = `#!${process.execPath}
const args = process.argv.slice(2);
const seesPackages = args.includes("--python");
const files = args.slice(args.indexOf("--") + 1);
if (files.includes("pkg/app.py")) {
  if (!seesPackages) console.log("pkg/app.py:1:6: error[import-not-found] ${PACKAGE_IMPORT.replaceAll("`", "\\`")}");
  console.log("pkg/app.py:2:6: error[import-not-found] ${RELATIVE_IMPORT}");
  console.log('pkg/app.py:4:14: error[invalid-assignment] ${TYPE_ERROR}');
}
process.exit(files.includes("pkg/app.py") ? 1 : 0);
`;
const installerThat = (body) => `import { spawnSync } from "node:child_process";
export const createPackageFolders = (installRoot, options) => () => {
  ${body}
};
`;
const INSTALLS = installerThat("return installRoot;");
const NEEDS_UV = installerThat(
  `const { error } = spawnSync("uv", [], { env: options });
  throw new Error("uv did not start: " + error.message);`,
);
const CANNOT_DOWNLOAD = installerThat(`throw new Error("${DOWNLOAD_FAILED}");`);

function temporaryFolder(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "preflight-ty-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFiles(dir, files);
  return dir;
}

async function checkApp(t, installer) {
  const repoRoot = temporaryFolder(t, {
    "automation.json": JSON.stringify({ checks: { languages: ["python"] } }),
    "pkg/app.py": "",
    [PINS]: "",
  });
  const tools = temporaryFolder(t, { ty: FAKE_TY });
  chmodSync(path.join(tools, "ty"), 0o755);
  const ciWorkflows = temporaryFolder(t, { [INSTALLER]: installer });
  const env = { PATH: tools, PREFLIGHT_CI_WORKFLOWS_DIR: ciWorkflows };
  const findings = await runTyCheck({ repoRoot, files: ["pkg/app.py"], env });
  return Map.groupBy(findings, ({ severity }) => severity);
}

const messages = (findings = []) => findings.map(({ message }) => message);

test("ty sees the packages pinned beside a file", async (t) => {
  const { error, warning } = Object.fromEntries(await checkApp(t, INSTALLS));
  assert.deepEqual(messages(warning), []);
  assert.deepEqual(messages(error), [RELATIVE_IMPORT, TYPE_ERROR]);
});

test("an import is not checked when its packages cannot be installed", async (t) => {
  const { error, warning } = Object.fromEntries(await checkApp(t, CANNOT_DOWNLOAD));
  assert.equal(warning.length, 1);
  assert.ok(warning[0].message.startsWith(`Not checked: ${PACKAGE_IMPORT}`));
  assert.ok(warning[0].message.includes(DOWNLOAD_FAILED));
  assert.ok(warning[0].remediation.includes(installCommand(PINS)));
  assert.deepEqual(messages(error), [RELATIVE_IMPORT, TYPE_ERROR]);
});

test("an import that cannot be checked because uv is missing blocks", async (t) => {
  const { error, warning } = Object.fromEntries(await checkApp(t, NEEDS_UV));
  assert.deepEqual(messages(warning), []);
  assert.ok(error[0].message.startsWith(`Not checked: ${PACKAGE_IMPORT}`));
  assert.match(error[0].remediation, /install uv/u);
});

test("the pins of a file are the requirements beside it, or the nearest lock above it", (t) => {
  const repoRoot = temporaryFolder(t, {
    "uv.lock": "",
    "tools/uv.lock": "",
    "tools/lint/requirements.txt": "",
  });
  assert.equal(findPinFile(repoRoot, "tools/lint/a.py"), "tools/lint/requirements.txt");
  assert.equal(findPinFile(repoRoot, "tools/other/b.py"), "tools/uv.lock");
  assert.equal(findPinFile(repoRoot, "c.py"), "uv.lock");
});

test("a file without pins has no packages to install", (t) => {
  assert.equal(findPinFile(temporaryFolder(t, { "a.py": "" }), "a.py"), undefined);
});
