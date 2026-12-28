import { cpSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { git, writeFiles } from "../policy-ratchets/test-repository.mjs";

export function makeTempWorkspace(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "glossary-policy-repo-"));
  writeFiles(dir, files);
  return dir;
}

export function makeBrokenLinkFixture(t, source, file) {
  const dir = makeTempWorkspace({});
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(source, dir, { recursive: true });
  renameSync(path.join(dir, `${file}.txt`), path.join(dir, file));
  return dir;
}

export function makeCommittedRepo(t, files) {
  const dir = makeTempWorkspace(files);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "--quiet");
  git(dir, "add", "--all");
  git(dir, "commit", "--quiet", "--message", "seed");
  return dir;
}
