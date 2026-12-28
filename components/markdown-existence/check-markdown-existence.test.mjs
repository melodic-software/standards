import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import Ajv2020 from "ajv/dist/2020.js";

import { CONFIG_REL, validateConfig } from "./check-markdown-existence.mjs";

const SCRIPT = path.join(import.meta.dirname, "check-markdown-existence.mjs");
const BODY = "# Page\n\nOne line.\nTwo lines.\nThree lines.\n";

function write(root, file, text = BODY) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function git(root, ...args) {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  execFileSync("git", ["-C", root, ...identity, "-c", "commit.gpgsign=false", ...args], {
    stdio: "pipe",
  });
}

function repository(t, files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "markdown-existence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--quiet", "--initial-branch=main");
  for (const [file, text] of Object.entries({ "seed.txt": "seed\n", ...files })) {
    write(root, file, text);
  }
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "base");
  return root;
}

function check(root, ...args) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], { encoding: "utf8" });
}

const againstHead = (root, ...args) => check(root, "--base-ref", "HEAD", ...args);
const staged = (root, ...files) => check(root, "--files", "--", ...files);
const config = (...allow) => JSON.stringify({ schemaVersion: 1, allow });

test("refuses a new nested README, untracked or staged, and names the fix", (t) => {
  const root = repository(t);
  write(root, "src/README.md");
  const untracked = againstHead(root);
  assert.equal(untracked.status, 1);
  assert.match(untracked.stderr, /^src\/README\.md: markdown-existence/);
  assert.match(untracked.stderr, /ADR.*glossary.*help.*delete/);
  git(root, "add", "-A");
  assert.equal(staged(root, "src/README.md").status, 1);
});

test("passes an edit or a deletion of an existing page", (t) => {
  const root = repository(t, { "src/README.md": BODY, "notes.md": BODY });
  write(root, "src/README.md", `${BODY}More.\n`);
  git(root, "rm", "--quiet", "notes.md");
  git(root, "add", "-A");
  assert.equal(againstHead(root).status, 0);
  assert.equal(staged(root, "src/README.md", "notes.md").status, 0);
});

test("refuses a rename into a refused place", (t) => {
  const root = repository(t, { "docs/adr/0001-a.md": BODY });
  git(root, "mv", "docs/adr/0001-a.md", "docs/a.md");
  assert.match(againstHead(root).stderr, /^docs\/a\.md:/);
  assert.equal(staged(root, "docs/a.md").status, 1);
});

test("passes the names, folders and fixtures allowed without configuration", (t) => {
  const root = repository(t);
  const files = [
    "README.md",
    "a/AGENTS.md",
    "a/SKILL.md",
    "a/GLOSSARY.md",
    "a/REVIEW-POLICY.md",
    "docs/review/policy.md",
    ".github/pull_request_template.md",
    ".github/ISSUE_TEMPLATE/bug.md",
    "docs/adr/0001-a.md",
    "LICENSE.md",
    "a/fixtures/page.md",
  ];
  for (const file of files) {
    write(root, file);
  }
  const result = againstHead(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`${files.length} new Markdown file`));
});

test("refuses a page beside code under .github", (t) => {
  const root = repository(t);
  write(root, ".github/capabilities/x/README.md");
  assert.equal(againstHead(root).status, 1);
});

test("passes a glob the repository allows, read from the index for staged files", (t) => {
  const root = repository(t);
  write(root, "prompts/a.md");
  write(
    root,
    ".github/markdown-existence.json",
    config({ glob: "prompts/**", reason: "Shipped." }),
  );
  assert.equal(againstHead(root).status, 0);
  git(root, "add", "prompts");
  assert.equal(staged(root, "prompts/a.md").status, 1);
  git(root, "add", "-A");
  assert.equal(staged(root, "prompts/a.md").status, 0);
});

test("allows delivered Markdown only through the repository's own configuration", (t) => {
  const root = repository(t);
  const files = ["standards/a/b.md", "guidance/a.md", "components/x/README.md"];
  for (const file of files) {
    write(root, file);
  }
  assert.equal(againstHead(root).status, 1);
  const own = path.join(import.meta.dirname, "../..", CONFIG_REL);
  write(root, CONFIG_REL, readFileSync(own, "utf8"));
  assert.equal(againstHead(root).status, 0);
});

test("refuses a glossary folder, because each module keeps its own GLOSSARY.md", (t) => {
  const root = repository(t);
  write(root, "docs/glossary/words.md");
  assert.equal(againstHead(root).status, 1);
  write(root, "src/orders/GLOSSARY.md");
  rmSync(path.join(root, "docs/glossary/words.md"));
  assert.equal(againstHead(root).status, 0);
});

test("passes a page that the merged branch added", (t) => {
  const root = repository(t);
  git(root, "switch", "--quiet", "-c", "side");
  write(root, "src/old.md");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "side");
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "--no-ff", "--no-commit", "side");
  assert.equal(staged(root, "src/old.md").status, 0);
});

test("says that nothing was compared without a base", (t) => {
  const root = repository(t);
  write(root, "src/README.md");
  const result = check(root);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /nothing was compared/);
});

test("rejects an entry without a reason", (t) => {
  const root = repository(t);
  write(root, ".github/markdown-existence.json", config({ glob: "prompts/**" }));
  const result = againstHead(root);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /allow\[0\].*reason/);
});

test("rejects a glob that allows everything", () => {
  for (const glob of ["**", "**/*", "*.md", "**/*.md", "*/**", "**/*.m*"]) {
    const value = JSON.parse(config({ glob, reason: "r" }));
    assert.throws(() => validateConfig(value), /allows everything/, glob);
  }
});

test("policy and config examples match their schemas", () => {
  const load = (file) => JSON.parse(readFileSync(path.join(import.meta.dirname, file), "utf8"));
  const ajv = new Ajv2020();
  const policy = load("policy.json");
  assert.ok(ajv.validate(load("policy.schema.json"), policy), ajv.errorsText());
  const schema = ajv.compile(load("repository-config.schema.json"));
  assert.ok(schema(JSON.parse(config({ glob: "a/**", reason: "r" }))));
  assert.ok(!schema(JSON.parse(config({ glob: "a/**" }))));
});
