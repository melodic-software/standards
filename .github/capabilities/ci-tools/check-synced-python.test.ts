import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CHECK = path.join(import.meta.dirname, "check-synced-python.ts");
const SOURCE = "components/worktree-reap/lib/worktree_in_use.py";
const COPY = "plugins/source-control/scripts/lib/worktree_in_use.py";
const RATCHET_CALL = "python3 scripts/lint-ratchet.py pyright --base-ref HEAD";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "check-synced-python-test-"));
after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function commitAll(clone: string): void {
  const identity = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.com"];
  for (const args of [
    ["init", "--quiet"],
    ["add", "--all"],
    ["commit", "--quiet", "--message=fixture"],
  ]) {
    execFileSync("git", [...identity, ...args], { cwd: clone, stdio: "pipe" });
  }
}

function makeClone(ratchet: string): string {
  const clone = fs.mkdtempSync(path.join(work, "clone-"));
  fs.mkdirSync(path.join(clone, "scripts"));
  fs.mkdirSync(path.join(clone, ".github"));
  fs.writeFileSync(path.join(clone, "scripts/lint-ratchet.py"), ratchet);
  fs.writeFileSync(path.join(clone, ".github/requirements-pyright.txt"), "");
  commitAll(clone);
  return clone;
}

function runCheck(clone: string) {
  return spawnSync(process.execPath, [CHECK], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CODE_PLUGINS_DIR: clone, RUNNER_TEMP: work },
  });
}

test("a finding in a synced copy fails and names the source file", () => {
  const report = `ABOVE ${COPY}:3 reportMissingTypeArgument\\nCheck again with: ${RATCHET_CALL}`;
  const clone = makeClone(`print("${report}")\nraise SystemExit(1)\n`);
  const { status, stdout } = runCheck(clone);
  assert.equal(status, 1, stdout);
  assert.match(stdout, new RegExp(`ABOVE ${SOURCE}:3 reportMissingTypeArgument`, "u"));
  assert.match(stdout, /Check again with: CLAUDE_CODE_PLUGINS_DIR=.*check-synced-python\.ts/u);
  assert.match(stdout, /::error title=Synced Python::.* Fix: .* Not a fix: /u);
  const source = fs.readFileSync(path.join(ROOT, SOURCE), "utf8");
  assert.equal(fs.readFileSync(path.join(clone, COPY), "utf8"), source);
});

test("the ratchet does not start when every synced Python file is the same", () => {
  const clone = makeClone("raise SystemExit(0)\n");
  assert.equal(runCheck(clone).status, 0);
  fs.writeFileSync(path.join(clone, "scripts/lint-ratchet.py"), "raise SystemExit(1)\n");
  commitAll(clone);
  const { status, stdout } = runCheck(clone);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /every synced Python file is the same/u);
});

test("a ratchet that cannot run fails with its reason", () => {
  const clone = makeClone(
    "import sys\nprint('no pinned pyright', file=sys.stderr)\nraise SystemExit(2)\n",
  );
  const { status, stdout, stderr } = runCheck(clone);
  assert.equal(status, 1, stdout);
  assert.match(stderr, /no pinned pyright/u);
  assert.match(stdout, /were not checked\. .* exit code 2\. Fix: /u);
});

test("a folder without the ratchet fails and says what to set", () => {
  const { status, stdout } = runCheck(work);
  assert.equal(status, 1, stdout);
  assert.match(stdout, /holds no scripts\/lint-ratchet\.py\. Set it to a throwaway clone/u);
});
