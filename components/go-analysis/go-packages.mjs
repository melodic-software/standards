import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { text } from "node:stream/consumers";

const HAS_GO_FILES = "{{if or .GoFiles .CgoFiles .TestGoFiles .XTestGoFiles}}{{.Dir}}{{end}}";

function run([command, ...args], { cwd, env }) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  if (result.error) throw result.error;
  return result;
}

// Why: with the GIT_DIR of a hook, a test that runs git would change the repository of the hook.
function forgetRepositoryOfHook(env) {
  const { stdout } = run(["git", "rev-parse", "--local-env-vars"], { env });
  const names = new Set(stdout.split("\n"));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.has(name)));
}

function findModule(root, folder) {
  if (existsSync(path.join(root, folder, "go.mod"))) return folder;
  return folder === "." ? undefined : findModule(root, path.posix.dirname(folder));
}

function groupByModule(root, files) {
  const folders = new Set(files.map((file) => path.posix.dirname(file)));
  const foldersByModule = Map.groupBy(folders, (folder) => findModule(root, folder));
  foldersByModule.delete(undefined);
  return foldersByModule;
}

function listPackages({ module, folders, cwd, env }) {
  const patterns = [...folders].map((folder) => `./${path.posix.relative(module, folder)}`);
  const { status, stdout, stderr } = run(
    ["go", "list", "-e", "-find", "-f", HAS_GO_FILES, ...patterns],
    { cwd, env: { ...env, PWD: cwd } },
  );
  if (status !== 0) throw new Error(`go list failed in ${module}: ${stderr.trim()}`);
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((folder) => `./${path.relative(cwd, folder)}`);
}

export async function listFailuresInPackages({ root, files, command: [command, ...args], env }) {
  if (files.length === 0) return [];
  const ownEnv = forgetRepositoryOfHook({ ...process.env, ...env });
  const failures = [];
  for (const [module, folders] of groupByModule(root, files)) {
    const cwd = path.resolve(root, module);
    const packages = listPackages({ module, folders, cwd, env: ownEnv });
    if (packages.length === 0) continue;
    const child = spawn(command, [...args, ...packages], {
      cwd,
      env: { ...ownEnv, PWD: cwd },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [stdout, stderr, [status]] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, "close"),
    ]);
    if (status !== 0) failures.push({ module, status, stdout, output: stdout + stderr });
  }
  return failures;
}
