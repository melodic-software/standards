import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { GIT_ENV } from "../policy-ratchets/test-repository.mjs";
import { runBiomeCheck } from "./biome-check.mjs";

const SIX = "export const six = (a, b, c, d, e, f) => [a, b, c, d, e, f];\n";
const FIVE = "export const five = (a, b, c, d, e) => [a, b, c, d, e];\n";
const AUTOMATION = JSON.stringify({ checks: { runChecks: { biomeMode: "enforcing" } } });

async function report(biomeConfig, sources) {
  const repo = mkdtempSync(path.join(os.tmpdir(), "biome-check-test-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
    const files = {
      "automation.json": AUTOMATION,
      "biome.json": JSON.stringify(biomeConfig, null, 2),
      ...sources,
    };
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      writeFileSync(path.join(repo, name), content, "utf8");
    }
    const diagnostics = await runBiomeCheck({ repoRoot: repo, files: Object.keys(sources) });
    assert.deepEqual(
      readdirSync(path.join(repo, ".git")).filter((name) => name.startsWith("biome-")),
      [],
      "no configuration is left behind",
    );
    return diagnostics.map(({ file, rule, severity }) => [file, rule, severity]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

const onlySix = (file) => [[file, "lint/complexity/useMaxParams", "error"]];

test("a file that the repository file excludes is not checked", async () => {
  const biomeConfig = { files: { includes: ["**", "!other"] } };
  assert.deepEqual(
    await report(biomeConfig, { "src/six.js": SIX, "other/six.js": SIX }),
    onlySix("src/six.js"),
  );
});

test("a repository file that lists what to check stops the check", async () => {
  await assert.rejects(
    report({ files: { includes: ["src/**"] } }, { "src/six.js": SIX }),
    /files\.includes lists what to check \(src\/\*\*\)/u,
  );
});

test("every file is checked when the repository file has no includes", async () => {
  assert.deepEqual(await report({}, { "other/six.js": SIX }), onlySix("other/six.js"));
});

test("a file that Git ignores is not checked", async () => {
  assert.deepEqual(await report({}, { ".gitignore": "out/\n", "out/six.js": SIX }), []);
});

test("a linked worktree is checked with its own files", async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "biome-check-test-"));
  const worktree = path.join(repo, "linked");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
      ].concat(args),
      { cwd: repo, env: GIT_ENV },
    );
  try {
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "seed");
    git("worktree", "add", "-q", worktree);
    writeFileSync(path.join(worktree, "automation.json"), AUTOMATION, "utf8");
    writeFileSync(path.join(worktree, "six.js"), SIX, "utf8");
    const diagnostics = await runBiomeCheck({ repoRoot: worktree, files: ["six.js"] });
    assert.deepEqual(
      diagnostics.map(({ file, rule }) => [file, rule]),
      [["six.js", "lint/complexity/useMaxParams"]],
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a report over the default output limit of Node.js is read", async () => {
  const functions = Array.from({ length: 5000 }, (_, index) => SIX.replace("six", `f${index}`));
  const found = await report({}, { "many.js": functions.join("") });
  assert.equal(found.length, functions.length);
});

test("the shared parameter limit applies whatever the repository file says", async () => {
  const reportWith = (useMaxParams) =>
    report(
      { linter: { rules: { complexity: { useMaxParams } } } },
      { "six.js": SIX, "five.js": FIVE },
    );
  assert.deepEqual(await reportWith({ level: "error", options: { max: 3 } }), onlySix("six.js"));
  assert.deepEqual(await reportWith({ level: "error", options: { max: 9 } }), onlySix("six.js"));
  assert.deepEqual(await reportWith("off"), onlySix("six.js"));
});
