import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  commitFiles,
  git,
  useRepository,
  writeFiles,
} from "../policy-ratchets/test-repository.mjs";
import { listRepoFiles } from "./lib/markdown-files.mjs";

test("the list holds each file on disk that Git tracks or does not ignore", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, {
    ".gitignore": "ignored.md\n",
    "broken-link.md": { symlink: "nowhere.md" },
    "deleted.md": "# Deleted",
    "link.md": { symlink: "tracked.md" },
    "outside-checkout.md": "# Outside the sparse checkout",
    "removed from index.md": "# Kept on disk",
    "replaced.md": "# Replaced",
    "tracked.md": "# Tracked",
  });
  fs.rmSync(path.join(rootDir, "deleted.md"));
  git(rootDir, "update-index", "--skip-worktree", "outside-checkout.md");
  fs.rmSync(path.join(rootDir, "outside-checkout.md"));
  git(rootDir, "rm", "-q", "--cached", "removed from index.md");
  fs.rmSync(path.join(rootDir, "replaced.md"));
  writeFiles(rootDir, {
    "folder/new.md": "# New",
    "ignored.md": "# Ignored",
    "replaced.md": { symlink: "nowhere.md" },
    "tracked.md": "# Edited",
  });

  assert.deepEqual(await listRepoFiles(rootDir), [
    ".gitignore",
    "folder/new.md",
    "link.md",
    "removed from index.md",
    "tracked.md",
  ]);
});

test("the list leaves out a file that is ignored since Git stopped tracking it", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { "local.md": "# Local", "tracked.md": "# Tracked" });
  writeFiles(rootDir, { ".gitignore": "local.md\n" });
  git(rootDir, "rm", "-q", "--cached", "local.md");

  assert.deepEqual(await listRepoFiles(rootDir), [".gitignore", "tracked.md"]);
});

test("the list leaves out a deleted file that Git assumes unchanged", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { "assumed.md": "# Assumed", "deleted.md": "# Deleted" });
  git(rootDir, "update-index", "--assume-unchanged", "assumed.md", "deleted.md");
  fs.rmSync(path.join(rootDir, "deleted.md"));

  assert.deepEqual(await listRepoFiles(rootDir), ["assumed.md"]);
});

test("during a merge conflict the list holds each file once", async (t) => {
  const { rootDir } = useRepository(t);
  commitFiles(rootDir, { "both.md": "# Base", "deleted.md": "# Base" });
  git(rootDir, "checkout", "-q", "-b", "other");
  commitFiles(rootDir, { "both.md": "# Other", "deleted.md": "# Other" });
  git(rootDir, "checkout", "-q", "main");
  git(rootDir, "rm", "-q", "deleted.md");
  commitFiles(rootDir, { "both.md": "# Main" });
  assert.throws(() => git(rootDir, "merge", "-q", "other"));

  assert.deepEqual(await listRepoFiles(rootDir), ["both.md", "deleted.md"]);
});
