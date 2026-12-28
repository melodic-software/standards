import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { git, writeFiles } from "../policy-ratchets/test-repository.mjs";
import { checkRepository, main } from "./check-glossaries.mjs";
import { makeCommittedRepo, makeTempWorkspace } from "./test-workspace.mjs";

const FIXTURES_DIR = path.join(import.meta.dirname, "fixtures");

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
  const repo = makeCommittedRepo(t, {
    "GLOSSARY.md": CLEAN_GLOSSARY,
    "README.md": README,
    "notes.txt": "Term",
  });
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
    ".github/glossary-policy.json": '{ "maxBytes": 1, "forbidUnreferencedTerms": false }',
  });
  rmSync(path.join(repo, ".github"), { recursive: true });
  rmSync(path.join(repo, "GLOSSARY.md"));

  const { findings } = await checkRepository({ repoRoot: repo, ref: "HEAD" });
  assert.deepEqual(
    findings.map((item) => item.rule),
    ["glossary-max-bytes"],
  );
});

test("--ref counts uses only in the selected tree, including a staged tree", async (t) => {
  const repoRoot = makeCommittedRepo(t, {
    "GLOSSARY.md": "# Glossary\n\n## Billing cycle\n\nA recurring period.\n",
    "README.md": README,
    "app.js": "const nextBillingCycle = 1;",
    "vendor/old.js": "billing_cycle",
    "override.json": "{}",
  });
  writeFiles(repoRoot, { "app.js": "const cycle = 1; // billing" });
  git(repoRoot, "add", "app.js");
  const staged = git(repoRoot, "write-tree");
  const override = path.join(repoRoot, "override.json");
  writeFiles(repoRoot, { "override.json": '{ "allowedMetadataPrefixes": ["Billing cycle"] }' });
  assert.deepEqual((await checkRepository({ repoRoot, ref: "HEAD" })).findings, []);
  const result = await run(["--repo", repoRoot, "--ref", staged, "--config", override, "--json"]);
  assert.equal(result.code, 1, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout).findings.map((f) => f.rule),
    ["unreferenced-term"],
  );
  writeFiles(repoRoot, { "app.js": "const billing_cycle = 2;", "override.json": "{}" });
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);
});

test("glossaries, the map, binaries and symlinks cannot supply a term's only use", async (t) => {
  const repoRoot = makeCommittedRepo(t, {
    ".github/glossary-policy.json": JSON.stringify({
      glossaryFileName: "WORDS.md",
      glossaryMapFileName: "INDEX.md",
      additionalGlossaryPaths: ["docs/shared.md"],
    }),
    "WORDS.md": "# Words\n\n## Parcel\n\nPart of a shipment.",
    "README.md": "[Glossary](INDEX.md)\n",
    "docs/shared.md": "# Shared\n\n## Shipment\n\nIncludes a parcel.",
    "INDEX.md": "# Index\n\n## Contexts\n\n- [Parcel](WORDS.md)\n- [Shipment](docs/shared.md)",
    "binary.dat": "parcel\0shipment",
    "alias.txt": { symlink: "WORDS.md" },
  });
  for (const ref of ["", "HEAD"]) {
    const { findings } = await checkRepository({ repoRoot, ref });
    assert.deepEqual(
      findings.map(({ rule, file }) => [rule, file]),
      [
        ["unreferenced-term", "docs/shared.md"],
        ["unreferenced-term", "WORDS.md"],
      ],
    );
    const scoped = await checkRepository({ repoRoot, ref, changedFiles: ["docs/shared.md"] });
    assert.deepEqual(scoped.findings, [findings[0]]);
  }
  writeFiles(repoRoot, { "app.js": "const HTTPParcelId = shipment_id;" });
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);
});

test("an unreferenced term fails at its heading until a whole word or identifier uses it", async (t) => {
  const glossary = readFileSync(path.join(FIXTURES_DIR, "bad/unreferenced/GLOSSARY.md"), "utf8");
  const dir = makeTempWorkspace({ "GLOSSARY.md": glossary, "README.md": README });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "billing.js");
  for (const text of ["", "pledger", "ledgers"]) {
    writeFileSync(source, text);
    const result = await run(["--repo", dir, "--json"]);
    assert.equal(result.code, 1, text);
    const { findings, stats } = JSON.parse(result.stdout);
    assert.equal(stats.findingCount, 1);
    assert.deepEqual(
      findings.map(({ rule, file, line }) => ({ rule, file, line })),
      [{ rule: "unreferenced-term", file: "GLOSSARY.md", line: 3 }],
    );
    assert.match(findings[0].message, /Ledger/u);
  }
  for (const text of ["the ledger.", "getLedgerId", "LedgerEntry", "get_ledger_id"]) {
    writeFileSync(source, text);
    assert.deepEqual((await checkRepository({ repoRoot: dir })).findings, [], text);
  }
});

test("working-tree checks preserve links to tracked symlinks while skipping symlinks for term use", async (t) => {
  const repoRoot = makeCommittedRepo(t, {
    "docs/real.md": "# Spec\n\n## Details\n\nParcel details.\n",
    "docs/link.md": { symlink: "real.md" },
    "README.md": README,
    "GLOSSARY.md": "# Glossary\n\n## Parcel\n\nSee [details](docs/link.md#details).\n",
  });
  assert.deepEqual((await checkRepository({ repoRoot })).findings, []);
});

test("internal-capital glossary terms match flat case-insensitive and split identifier uses", async (t) => {
  const repoRoot = makeCommittedRepo(t, {
    "README.md": README,
    "GLOSSARY.md": "# Glossary\n\n## GitHub\n\nCode host.\n\n## OAuth\n\nDelegated auth.\n",
    "notes.txt": "mygithub\n",
  });
  assert.deepEqual(
    (await checkRepository({ repoRoot })).findings.map((f) => f.rule),
    ["unreferenced-term", "unreferenced-term"],
  );
  for (const text of ["github and oauth", "GITHUB and OAUTH", "getGitHubToken OAuthClient"]) {
    writeFiles(repoRoot, { "notes.txt": text });
    assert.deepEqual((await checkRepository({ repoRoot })).findings, [], text);
  }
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
