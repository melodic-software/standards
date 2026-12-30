import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(new URL("time-git-hooks.sh", import.meta.url));
const temp = mkdtempSync(path.join(os.tmpdir(), "time-git-hooks-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));

const bin = path.join(temp, "bin");
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  PATH: `${bin}${path.delimiter}${process.env.PATH}`,
};

function run(command, ...args) {
  return spawnSync(command, args, { encoding: "utf8", env });
}

function git(directory, ...args) {
  const identity = ["-c", "user.name=Fixture", "-c", "user.email=fixture@noreply.github.com"];
  const { status, stdout, stderr } = run("git", "-C", directory, ...identity, ...args);
  assert.equal(status, 0, stderr);
  return stdout.trim();
}

function commitFile(directory, name) {
  writeFileSync(path.join(directory, name), "text\n");
  git(directory, "add", name);
  git(directory, "commit", "-q", "-m", `test: add ${name}`);
  return git(directory, "rev-parse", "HEAD");
}

function makeShallowRepository() {
  const origin = path.join(temp, "origin");
  const shallow = path.join(temp, "shallow");
  git(temp, "init", "-q", "-b", "main", origin);
  commitFile(origin, "first.txt");
  const base = commitFile(origin, "README.md");
  git(temp, "clone", "-q", "--depth", "1", pathToFileURL(origin).href, shallow);
  commitFile(shallow, "unpushed.txt");
  git(shallow, "checkout", "-q", "--detach", base);
  const change = commitFile(shallow, "changed.txt");
  git(shallow, "checkout", "-q", "main");
  return { shallow, base, change };
}

function stubTimes(times) {
  const results = Object.entries(times).map(([side, median]) => ({
    parameters: { side: { value: side } },
    summary: { time_wall_clock: { median } },
  }));
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "lefthook"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(
    path.join(bin, "hyperfine"),
    `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ results })}'\n`,
    { mode: 0o755 },
  );
}

test("times origin/main of the repository and a commit that no branch of it holds", () => {
  const { shallow, base, change } = makeShallowRepository();
  for (const [name, times, expected] of [
    ["equal", { base: 1, change: 1 }, 0],
    ["slower", { base: 1, change: 9 }, 1],
  ]) {
    stubTimes(times);
    const trees = path.join(temp, name);
    const { status, stdout, stderr } = run("bash", SCRIPT, trees, shallow, "origin/main", change);
    assert.equal(status, expected, stdout + stderr);
    assert.equal(git(path.join(trees, "base"), "rev-parse", "main"), base);
    assert.equal(git(path.join(trees, "change"), "rev-parse", "main"), change);
  }
});
