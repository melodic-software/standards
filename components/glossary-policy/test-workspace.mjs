import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { git, writeFiles } from "../policy-ratchets/test-repository.mjs";

export function makeCommittedRepo(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "glossary-policy-repo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "--quiet");
  writeFiles(dir, files);
  git(dir, "add", "--all");
  git(dir, "commit", "--quiet", "--message", "seed");
  return dir;
}
