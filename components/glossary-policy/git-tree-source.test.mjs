import assert from "node:assert/strict";
import { existsSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { git, writeFiles } from "../policy-ratchets/test-repository.mjs";
import { checkRepository, main } from "./check-glossaries.mjs";
import { makeCommittedRepo } from "./test-workspace.mjs";

const CLEAN_GLOSSARY = "# Glossary\n\n## Term\n\nA definition.\n";
const BROKEN_GLOSSARY = "# Glossary\n\n**Bold**: not a heading.\n";
const README = "[Glossary](GLOSSARY.md)\n";

async function run(args) {
  let stdout = "";
  let stderr = "";
  const code = await main(args, {
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
  });
  return { code, stdout, stderr };
}

test("--ref reads glossaries and repo config from the ref, not the working tree", async (t) => {
  const repo = makeCommittedRepo(t, { "GLOSSARY.md": CLEAN_GLOSSARY, "README.md": README });
  writeFiles(repo, {
    "GLOSSARY.md": BROKEN_GLOSSARY,
    ".github/glossary-policy.json": "not json",
    "untracked/GLOSSARY.md": BROKEN_GLOSSARY,
  });

  const result = await run(["--repo", repo, "--ref", "HEAD", "--json"]);
  assert.equal(result.stderr, "");
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.stdout).stats.glossaryCount, 1);
});

test("--ref applies the config committed at the ref", async (t) => {
  const repo = makeCommittedRepo(t, {
    "GLOSSARY.md": CLEAN_GLOSSARY,
    "README.md": README,
    ".github/glossary-policy.json": '{ "maxBytes": 1 }',
  });
  rmSync(path.join(repo, ".github"), { recursive: true });
  rmSync(path.join(repo, "GLOSSARY.md"));

  const { findings } = await checkRepository({ repoRoot: repo, ref: "HEAD" });
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["glossary-max-bytes"],
  );
});

test("--ref skips symlinks", async (t) => {
  const repo = makeCommittedRepo(t, { "docs/real.md": CLEAN_GLOSSARY });
  symlinkSync("docs/real.md", path.join(repo, "GLOSSARY.md"));
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", "link");

  const { stats } = await checkRepository({ repoRoot: repo, ref: "HEAD" });
  assert.equal(stats.glossaryCount, 0);
});

test("--ref runs no repo-local smudge, clean or textconv filter", async (t) => {
  const repo = makeCommittedRepo(t, {
    "GLOSSARY.md": CLEAN_GLOSSARY,
    ".gitattributes": "GLOSSARY.md filter=probe diff=probe\n",
  });
  const marker = path.join(repo, "filter-ran");
  const probe = `touch "${marker}"; cat`;
  for (const key of ["filter.probe.smudge", "filter.probe.clean", "diff.probe.textconv"]) {
    git(repo, "config", key, probe);
  }

  const { stats } = await checkRepository({ repoRoot: repo, ref: "HEAD" });
  assert.equal(stats.glossaryCount, 1);
  assert.equal(existsSync(marker), false);
});

test("--ref with an unknown ref fails with an explicit error", async (t) => {
  const repo = makeCommittedRepo(t, { "GLOSSARY.md": CLEAN_GLOSSARY });
  const result = await run(["--repo", repo, "--ref", "no-such-ref"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unknown git ref "no-such-ref"/u);
});

test("--ref names the path, oid and remedy when a blob is missing", async (t) => {
  const repo = makeCommittedRepo(t, { "GLOSSARY.md": CLEAN_GLOSSARY });
  const oid = git(repo, "rev-parse", "HEAD:GLOSSARY.md");
  unlinkSync(path.join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2)));

  const result = await run(["--repo", repo, "--ref", "HEAD"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, new RegExp(`"GLOSSARY\\.md".*${oid}.*without --ref`, "u"));
});
