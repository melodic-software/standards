import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { git, useRepository } from "./test-repository.mjs";

const repositoryRoot = path.join(import.meta.dirname, "../..");
const commitsWithGit = /\bgit\b[^;]*"commit"/u;
const usesTestRepository = /from "[^"]*\/test-repository\.mjs"/u;
const turnsSigningOff = /commit\.gpgsign=false/u;

test("a test repository ignores the developer's own git settings", (t) => {
  const { rootDir } = useRepository(t);
  assert.throws(() => git(rootDir, "config", "--global", "--get", "commit.gpgsign"));
});

test("every JavaScript test that commits is isolated from the developer's git settings", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.test.mjs"],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  const exposed = files
    .split("\0")
    .filter((file) => file && fs.existsSync(path.join(repositoryRoot, file)))
    .filter((file) => {
      const text = fs.readFileSync(path.join(repositoryRoot, file), "utf8");
      return (
        commitsWithGit.test(text) && !usesTestRepository.test(text) && !turnsSigningOff.test(text)
      );
    });
  assert.deepEqual(
    exposed,
    [],
    `${exposed.join(", ")}: these commits are signed with the developer's key. Fix: pass GIT_ENV from components/policy-ratchets/test-repository.mjs to every git call.`,
  );
});
