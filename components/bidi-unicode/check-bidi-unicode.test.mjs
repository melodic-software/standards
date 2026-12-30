import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  classifyCodePoint,
  formatFinding,
  listGitBinaryPaths,
  parseNullDelimitedPaths,
  scanFiles,
  scanText,
} from "./check-bidi-unicode.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT_PATH = path.join(import.meta.dirname, "check-bidi-unicode.mjs");

async function tempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function scanBytes(dir, name, bytes, options) {
  await writeFile(path.join(dir, name), bytes);
  return scanFiles(dir, [name], options);
}

const codePoints = (findings) => findings.map((finding) => finding.codePoint);

test("scanText detects every blocked bidirectional, zero-width, NUL, variation selector, BOM, and Unicode tag range", () => {
  const cases = [
    ["nul-byte", 0x0000, "U+0000"],
    ["bidi-control", 0x061c, "U+061C"],
    ["zero-width-mark", 0x200b, "U+200B"],
    ["bidi-override", 0x202e, "U+202E"],
    ["zero-width-invisible", 0x2060, "U+2060"],
    ["bidi-isolate", 0x2066, "U+2066"],
    ["variation-selector", 0xfe0f, "U+FE0F"],
    ["bom-or-zwnbsp", 0xfeff, "U+FEFF"],
    ["unicode-tag", 0xe0041, "U+E0041"],
    ["variation-selector-supplement", 0xe0100, "U+E0100"],
  ];
  for (const [category, codePoint, expectedCode] of cases) {
    assert.equal(classifyCodePoint(codePoint), category);
    const sample = `line 1\nab${String.fromCodePoint(codePoint)}cd`;
    const findings = scanText(sample, "AGENTS.md");
    assert.deepEqual(findings, [
      { file: "AGENTS.md", line: 2, column: 3, codePoint: expectedCode, category },
    ]);
    assert.match(formatFinding(findings[0]), /AML\.CS0041/);
  }
});

test("scanText allows normal ASCII, accented UTF-8, and standard symbols", () => {
  const clean = "Plain ASCII, café, résumé, naïve, em—dash, and checkmark ✓.\n";
  assert.deepEqual(scanText(clean, "README.md"), []);
});

test("scanFiles catches NUL-byte, invalid-UTF-8, .cursorrules, unlisted non-UTF-8, and UTF-16 payloads while skipping declared binaries", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-test-");
  const poisoned = Buffer.concat([
    Buffer.from("safe", "utf8"),
    Buffer.from([0x00]),
    Buffer.from("\u202e", "utf8"),
  ]);
  const nulFindings = await scanBytes(dir, "AGENTS.md", poisoned);
  assert.deepEqual(codePoints(nulFindings), ["U+0000", "U+202E"]);

  const invalidUtf8Poisoned = Buffer.concat([
    Buffer.from("safe", "utf8"),
    Buffer.from([0xff]),
    Buffer.from(String.fromCodePoint(0xe0041), "utf8"),
  ]);
  const cursorRulesFindings = await scanBytes(dir, ".cursorrules", invalidUtf8Poisoned, {
    gitBinaryPaths: new Set([".cursorrules"]),
  });
  assert.deepEqual(codePoints(cursorRulesFindings), ["U+E0041"]);

  const unlistedFindings = await scanBytes(dir, "mystery.unlisted", invalidUtf8Poisoned);
  assert.deepEqual(
    unlistedFindings.map((finding) => finding.category),
    ["unicode-tag", "unclassified-non-utf8"],
  );
  assert.match(formatFinding(unlistedFindings[1]), /unclassified-non-utf8/);

  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi\u202e", "utf16le")]);
  const leFindings = await scanBytes(dir, "utf16le.md", utf16le);
  assert.deepEqual(codePoints(leFindings), ["U+FEFF", "U+202E"]);

  const utf16be = Buffer.from(utf16le);
  utf16be.swap16();
  const beFindings = await scanBytes(dir, "utf16be.md", utf16be);
  assert.deepEqual(codePoints(beFindings), ["U+FEFF", "U+202E"]);

  const oddUtf16be = Buffer.concat([utf16be, Buffer.from([0x00])]);
  const oddBeFindings = await scanBytes(dir, "utf16be-odd.md", oddUtf16be);
  assert.deepEqual(codePoints(oddBeFindings), ["U+FEFF", "U+202E"]);

  const binaryBlob = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00, 0x80, 0xff]);
  await writeFile(path.join(dir, "logo.png"), binaryBlob);
  await writeFile(path.join(dir, "gradle-wrapper.jar"), binaryBlob);
  await writeFile(path.join(dir, "artifact.unlistedbin"), binaryBlob);
  assert.deepEqual(
    await scanFiles(dir, ["logo.png", "gradle-wrapper.jar", "artifact.unlistedbin"], {
      gitBinaryPaths: new Set(["artifact.unlistedbin"]),
    }),
    [],
  );
});

test("listGitBinaryPaths reads .gitattributes strictly from a trusted ref and ignores PR-branch binary edits", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-gitattr-");
  const git = (...args) =>
    assert.equal(spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" }).status, 0);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  await writeFile(
    path.join(dir, ".gitattributes"),
    "* text=auto\n*.trustedbin binary\nAGENTS.md binary\n.cursorrules binary\n.envrc binary\n",
    "utf8",
  );
  git("add", ".gitattributes");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");

  git("checkout", "-q", "-b", "pr-branch");
  await writeFile(
    path.join(dir, ".gitattributes"),
    "* text=auto\n*.trustedbin binary\n*.evilbin binary\nbin/* binary\n",
    "utf8",
  );
  await mkdir(path.join(dir, "bin"));
  await writeFile(path.join(dir, "bin/deploy"), "echo \u202e\n", "utf8");
  git("add", ".gitattributes", "bin/deploy");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "pr edit");

  const trustedBinaries = listGitBinaryPaths(
    dir,
    [
      "artifact.trustedbin",
      "artifact.evilbin",
      "bin/deploy",
      "AGENTS.md",
      ".cursorrules",
      ".envrc",
    ],
    "main",
  );
  assert.deepEqual([...trustedBinaries], ["artifact.trustedbin"]);

  assert.deepEqual(
    [...listGitBinaryPaths(dir, ["artifact.trustedbin", "artifact.evilbin"], null)],
    [],
  );

  const cliResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, "--root", dir, "--attr-source", "main"],
    { encoding: "utf8" },
  );
  assert.equal(cliResult.status, 1);
  assert.match(cliResult.stderr, /bin\/deploy:1:6 U\+202E \(bidi-override\)/);
});

test("scanFiles skips directories and symlinks but fails closed on missing tracked files", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-entries-");
  await mkdir(path.join(dir, "submodule-dir"));
  await symlink(path.join(dir, "submodule-dir"), path.join(dir, "dir-link"));
  await symlink(path.join(dir, "missing-target"), path.join(dir, "broken-link"));
  await writeFile(path.join(dir, "clean.md"), "Clean text\n", "utf8");
  assert.deepEqual(
    await scanFiles(dir, ["submodule-dir", "dir-link", "broken-link", "clean.md"]),
    [],
  );
  await assert.rejects(() => scanFiles(dir, ["deleted.md"]), { code: "ENOENT" });
});

test("scanFiles reports findings and the first missing file in input order across many files", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-order-");
  const names = Array.from({ length: 70 }, (_, index) => `file-${index}.md`);
  await Promise.all(
    names.map((name) => writeFile(path.join(dir, name), "a\u200bb\n\u202e", "utf8")),
  );
  const findings = await scanFiles(dir, names);
  assert.deepEqual(
    findings.map(({ file, line, column }) => `${file}:${line}:${column}`),
    names.flatMap((name) => [`${name}:1:2`, `${name}:2:1`]),
  );
  await assert.rejects(() => scanFiles(dir, [...names, "gone-b.md", "gone-a.md"]), {
    code: "ENOENT",
    path: path.join(dir, "gone-b.md"),
  });
});

test("scanFiles reports each finding of a large file", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-large-");
  const moreThanTheStackHolds = 200_000;
  const { length } = await scanBytes(dir, "notes.md", Buffer.alloc(moreThanTheStackHolds));
  assert.equal(length, moreThanTheStackHolds);
});

test("parseNullDelimitedPaths decodes UTF-8 paths and fails closed on non-UTF-8 filenames", () => {
  const valid = Buffer.from("AGENTS.md\0docs/guide.md\0", "utf8");
  assert.deepEqual(parseNullDelimitedPaths(valid), ["AGENTS.md", "docs/guide.md"]);

  const invalid = Buffer.from([0x64, 0x6f, 0x63, 0x73, 0x2f, 0xff, 0x2e, 0x6d, 0x64, 0x00]);
  assert.throws(() => parseNullDelimitedPaths(invalid), /not valid UTF-8/);
});

test("CLI exits 1 with actionable finding on poisoned file and 0 on clean repo", async (t) => {
  const dir = await tempDir(t, "bidi-unicode-cli-");
  const poisoned = path.join(dir, "CLAUDE.md");
  await writeFile(poisoned, `safe text ${String.fromCodePoint(0xe0020)}hidden\n`, "utf8");
  const bad = spawnSync(process.execPath, [SCRIPT_PATH, "--root", dir, "CLAUDE.md"], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /CLAUDE\.md:1:11 U\+E0020 \(unicode-tag\)/);

  const clean = spawnSync(process.execPath, [SCRIPT_PATH, "--root", REPO_ROOT], {
    encoding: "utf8",
  });
  assert.equal(clean.status, 0, clean.stderr);
});
