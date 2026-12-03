import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { classifyCodePoint, formatFinding, scanFiles, scanText } from "./check-bidi-unicode.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT_PATH = path.join(import.meta.dirname, "check-bidi-unicode.mjs");

test("scanText detects every blocked bidirectional, zero-width, BOM, and Unicode tag range", () => {
  const cases = [
    ["bidi-override", 0x202e, "U+202E"],
    ["bidi-isolate", 0x2066, "U+2066"],
    ["zero-width-mark", 0x200b, "U+200B"],
    ["bom-or-zwnbsp", 0xfeff, "U+FEFF"],
    ["unicode-tag", 0xe0041, "U+E0041"],
  ];
  for (const [category, codePoint, expectedCode] of cases) {
    assert.equal(classifyCodePoint(codePoint), category);
    const sample = `line 1\nab${String.fromCodePoint(codePoint)}cd`;
    const findings = scanText(sample, "AGENTS.md");
    assert.deepEqual(findings, [
      {
        file: "AGENTS.md",
        line: 2,
        column: 3,
        codePoint: expectedCode,
        category,
      },
    ]);
    assert.match(formatFinding(findings[0]), /AML\.CS0041/);
  }
});

test("scanText allows normal ASCII, accented UTF-8, and standard symbols", () => {
  const clean = "Plain ASCII, café, résumé, naïve, em—dash, and checkmark ✓.\n";
  assert.deepEqual(scanText(clean, "README.md"), []);
});

test("scanFiles skips binary files containing NUL bytes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bidi-unicode-test-"));
  try {
    const payload = Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from("\u202e", "utf8")]);
    await writeFile(path.join(dir, "binary.bin"), payload);
    assert.deepEqual(await scanFiles(dir, ["binary.bin"]), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI exits 1 with actionable finding on poisoned file and 0 on clean repo", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bidi-unicode-cli-"));
  try {
    const poisoned = path.join(dir, "CLAUDE.md");
    await writeFile(poisoned, `safe text ${String.fromCodePoint(0xe0020)}hidden\n`, "utf8");
    const bad = spawnSync(process.execPath, [SCRIPT_PATH, "--root", dir, "CLAUDE.md"], {
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /CLAUDE\.md:1:11 U\+E0020 \(unicode-tag\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const clean = spawnSync(process.execPath, [SCRIPT_PATH, "--root", REPO_ROOT], {
    encoding: "utf8",
  });
  assert.equal(clean.status, 0, clean.stderr);
});
