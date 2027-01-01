import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const TOOL_REPOSITORY = "https://homes.test/tools";
export const PARTS_REPOSITORY = "https://homes.test/parts";
export const TOOL_PATH = "components/shared-files/fetch-shared-files.mjs";
export const STARTER_PATH = "components/shared-files/shared-files.mjs";
export const PARTS_FOLDER = ".shared-files/parts";
export const BUTTON = `${PARTS_FOLDER}/ui/button.js`;
const EMPTY_FILE = path.join(import.meta.dirname, "no-such-git-config");
const read = (name) => fs.readFileSync(path.join(import.meta.dirname, name), "utf8");

export const ENVIRONMENT = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: EMPTY_FILE,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: os.tmpdir(),
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export const git = (folder, ...args) =>
  execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    env: ENVIRONMENT,
    stdio: "pipe",
  }).trim();

export function write(folder, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(folder, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

export function commit(folder, files) {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", "change files");
  return git(folder, "rev-parse", "HEAD");
}

function createRepository(folder, files) {
  fs.mkdirSync(folder);
  git(folder, "init", "--quiet", "--template=", "--initial-branch=trunk");
  return commit(folder, files);
}

export function redirect(addresses) {
  const entries = Object.entries(addresses);
  return Object.fromEntries([
    ["GIT_CONFIG_COUNT", String(entries.length)],
    ...entries.flatMap(([from, to], index) => [
      [`GIT_CONFIG_KEY_${index}`, `url.${to}.insteadOf`],
      [`GIT_CONFIG_VALUE_${index}`, from],
    ]),
  ]);
}

function createTemplate() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "shared-files-template-"));
  process.once("exit", () => fs.rmSync(folder, { recursive: true, force: true }));
  const toolCommit = createRepository(path.join(folder, "tools"), {
    [TOOL_PATH]: read("fetch-shared-files.mjs"),
    [STARTER_PATH]: read("shared-files.mjs"),
  });
  const firstCommit = createRepository(path.join(folder, "parts"), {
    "ui/button.js": "first\r\n",
    "ui/icon.bin": Buffer.from([0, 255, 10, 13]),
    "secret/plan.txt": "not wanted",
  });
  const manifest = {
    tool: { repository: TOOL_REPOSITORY, commit: toolCommit, path: TOOL_PATH },
    homes: [{ repository: PARTS_REPOSITORY, commit: firstCommit, to: PARTS_FOLDER, paths: ["ui"] }],
  };
  createRepository(path.join(folder, "consumer"), {
    "shared-files.mjs": read("shared-files.mjs"),
    "shared-files.json": JSON.stringify(manifest),
    ".gitignore": "/.shared-files/\n",
  });
  write(folder, {
    "record-pauses.mjs": `import fs from "node:fs";
Atomics.wait = (_cells, _index, _value, milliseconds) => {
  fs.appendFileSync(new URL("pauses", import.meta.url), \`\${milliseconds}\\n\`);
  return "timed-out";
};`,
    pauses: "",
  });
  return { folder, manifest };
}

const template = createTemplate();

export function setUp(t) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shared-files-test-")));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.cpSync(template.folder, top, { recursive: true });
  const manifest = structuredClone(template.manifest);
  const [tools, parts, consumer] = ["tools", "parts", "consumer"].map((name) =>
    path.join(top, name),
  );

  const online = redirect({
    [TOOL_REPOSITORY]: pathToFileURL(tools).href,
    [PARTS_REPOSITORY]: pathToFileURL(parts).href,
  });
  const nowhere = pathToFileURL(path.join(top, "unreachable")).href;
  const offline = redirect({ [TOOL_REPOSITORY]: nowhere, [PARTS_REPOSITORY]: nowhere });
  const recordPauses = `--import=${pathToFileURL(path.join(top, "record-pauses.mjs")).href}`;
  const environmentWith = (extra) => ({
    ...ENVIRONMENT,
    NODE_OPTIONS: `${ENVIRONMENT.NODE_OPTIONS ?? ""} ${recordPauses}`,
    ...extra,
  });
  return {
    parts,
    tools,
    consumer,
    online,
    offline,
    environmentWith,
    run(args = [], extra = online, folder = ".") {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ["shared-files.mjs", ...args],
        { cwd: path.join(consumer, folder), encoding: "utf8", env: environmentWith(extra) },
      );
      return { status, stdout, stderr };
    },
    record(change) {
      Object.assign(manifest.homes[0], change);
      write(consumer, { "shared-files.json": JSON.stringify(manifest) });
    },
    recordTool(change) {
      Object.assign(manifest.tool, change);
      write(consumer, { "shared-files.json": JSON.stringify(manifest) });
    },
    propose(change, folder = ".") {
      const file = path.join(folder, "shared-files.json");
      const original = fs.readFileSync(path.join(consumer, file), "utf8");
      const proposal = JSON.parse(original);
      change(proposal);
      const ref = commit(consumer, { [file]: JSON.stringify(proposal) });
      write(consumer, { [file]: original });
      return ref;
    },
    read: (name) => fs.readFileSync(path.join(consumer, name), "utf8"),
    pauses: () =>
      fs.readFileSync(path.join(top, "pauses"), "utf8").split("\n").filter(Boolean).map(Number),
    has: (name) => fs.existsSync(path.join(consumer, name)),
  };
}

export function assertFails({ status, stderr }, message) {
  assert.match(stderr, message);
  assert.equal(status, 1);
}

export function assertSucceeds({ status, stderr }) {
  assert.equal(stderr, "");
  assert.equal(status, 0);
}
