import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { runCommentHygiene } from "./comment-hygiene.mjs";

const MARKER = "FIX" + "ME";

function makeTempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "standards-comment-hygiene-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function putProgram(dir, name, script) {
  const file = path.join(dir, name);
  writeFileSync(file, script, "utf8");
  chmodSync(file, 0o755);
}

function findProgram(name) {
  return execFileSync("bash", ["-c", 'type -P "$1"', "_", name], { encoding: "utf8" }).trim();
}

test("the number of programs started does not grow with the number of files", async (t) => {
  const repoRoot = makeTempDir(t);
  const programs = makeTempDir(t);
  const log = path.join(programs, "started.log");
  writeFileSync(log, "", "utf8");
  for (const name of ["awk", "cat"]) {
    putProgram(
      programs,
      name,
      `#!/bin/sh\necho ${name} >>"${log}"\nexec "${findProgram(name)}" "$@"\n`,
    );
  }
  const files = Array.from({ length: 40 }, (_, index) => `file-${index}.ts`);
  for (const file of files) {
    writeFileSync(path.join(repoRoot, file), `const a = 1;\n// ${MARKER}: later\n`, "utf8");
  }

  const diagnostics = await runCommentHygiene({
    repoRoot,
    files,
    env: { PATH: `${programs}${path.delimiter}${process.env.PATH}` },
  });

  assert.deepEqual(
    diagnostics.map(({ file, line, rule }) => ({ file, line, rule })),
    files.map((file) => ({ file, line: 2, rule: "warning-marker" })),
  );
  assert.deepEqual(readFileSync(log, "utf8").split("\n").filter(Boolean), ["awk"]);
});

test("a TODO is reported with and without an issue, and the fix offers no other marker", async (t) => {
  const repoRoot = makeTempDir(t);
  const word = "TO" + "DO";
  const comments = [`${word}: later`, `${word}(#12): later`, `${word}(owner/repo#12): later`];
  writeFileSync(
    path.join(repoRoot, "a.ts"),
    comments.map((comment) => `// ${comment}\n`).join(""),
    "utf8",
  );

  const diagnostics = await runCommentHygiene({ repoRoot, files: ["a.ts"], env: {} });

  assert.deepEqual(
    diagnostics.map(({ line, rule }) => ({ line, rule })),
    comments.map((_, index) => ({ line: index + 1, rule: "warning-marker" })),
  );
  for (const { remediation } of diagnostics) {
    assert.match(remediation, /put it in an issue/u);
    assert.doesNotMatch(remediation, /\(#/u);
  }
});

test("binary files are not read, and the text files beside them are", async (t) => {
  const repoRoot = makeTempDir(t);
  const files = ["talk.mp4", "PHOTO.JPG", "a.ts"];
  for (const file of files) {
    writeFileSync(path.join(repoRoot, file), `// ${MARKER}: later\n`, "utf8");
  }

  const diagnostics = await runCommentHygiene({ repoRoot, files, env: {} });

  assert.deepEqual(
    diagnostics.map(({ file }) => file),
    ["a.ts"],
  );
});

test("a scan that could not read the files is an error, not a pass", async (t) => {
  const repoRoot = makeTempDir(t);
  const programs = makeTempDir(t);
  putProgram(programs, "awk", "#!/bin/sh\nexit 3\n");
  writeFileSync(path.join(repoRoot, "a.ts"), `const a = 1;\n// ${MARKER}: later\n`, "utf8");

  await assert.rejects(
    runCommentHygiene({
      repoRoot,
      files: ["a.ts"],
      env: { PATH: `${programs}${path.delimiter}${process.env.PATH}` },
    }),
    /comment-hygiene scan failed/u,
  );
});

test("files that the comment policy leaves out are not scanned for markers", async (t) => {
  const repoRoot = makeTempDir(t);
  const files = ["saved/page.html", "own.html"];
  mkdirSync(path.join(repoRoot, "saved"));
  for (const file of files) {
    writeFileSync(path.join(repoRoot, file), `// ${MARKER}: later\n`, "utf8");
  }
  const scan = async () =>
    (await runCommentHygiene({ repoRoot, files, env: {} })).map(({ file }) => file);

  assert.deepEqual(await scan(), files);

  const conventions = { commentPolicy: { exclude: ["saved/**/*.html"] } };
  writeFileSync(path.join(repoRoot, "automation.json"), JSON.stringify({ conventions }), "utf8");
  assert.deepEqual(await scan(), ["own.html"]);
});
