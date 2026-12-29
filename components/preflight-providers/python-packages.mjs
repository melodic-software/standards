import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  CI_WORKFLOWS_REMEDIATION,
  findInCiWorkflows,
  isRegularFile,
} from "./ci-workflows-checkout.mjs";

const CI_PACKAGE_INSTALLER = ".github/actions/check-static-analysis/tools/pinned-packages.mjs";
const REQUIREMENTS_FILE = "requirements.txt";
const LOCK_FILE = "uv.lock";
const DOWNLOAD_LIMITS = Object.freeze({ UV_HTTP_TIMEOUT: "5", UV_HTTP_RETRIES: "1" });

function foldersUpToRoot(file) {
  const folder = path.posix.dirname(file);
  return folder === "." ? [folder] : [folder, ...foldersUpToRoot(folder)];
}

export function findPinFile(repoRoot, file) {
  const besideFile = path.posix.join(path.posix.dirname(file), REQUIREMENTS_FILE);
  const locks = foldersUpToRoot(file).map((folder) => path.posix.join(folder, LOCK_FILE));
  return [besideFile, ...locks].find((candidate) => isRegularFile(path.join(repoRoot, candidate)));
}

export const installCommand = (pinFile) =>
  path.posix.basename(pinFile) === LOCK_FILE
    ? `uv sync --locked --project ${path.posix.dirname(pinFile)}`
    : `uv venv --allow-existing && uv pip install --require-hashes -r ${pinFile}`;

const isUvMissing = (env) =>
  spawnSync("uv", ["--version"], { env: { ...process.env, ...env } }).error?.code === "ENOENT";

async function installPins({ repoRoot, pinFile, env, installRoot }) {
  const installer = findInCiWorkflows(CI_PACKAGE_INSTALLER, env);
  if (!installer) {
    return {
      problem: `the installer that CI uses was not found. ${CI_WORKFLOWS_REMEDIATION}`,
      isToolMissing: true,
    };
  }
  try {
    const { createPackageFolders } = await import(pathToFileURL(installer).href);
    const install = createPackageFolders(installRoot, {
      ...DOWNLOAD_LIMITS,
      ...process.env,
      ...env,
    });
    const text = readFileSync(path.join(repoRoot, pinFile), "utf8");
    return { folder: install({ file: pinFile, text }) };
  } catch (error) {
    return { problem: error.message, isToolMissing: isUvMissing(env) };
  }
}

export async function withPinnedPackages({ repoRoot, pinFile, env }, use) {
  const installRoot = mkdtempSync(path.join(os.tmpdir(), "preflight-python-packages-"));
  try {
    return use(await installPins({ repoRoot, pinFile, env, installRoot }));
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
}
