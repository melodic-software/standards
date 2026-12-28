import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.join(import.meta.dirname, "check-source-syntax.mjs");
const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };

function repositoryWith(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "source-syntax-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "--quiet"], { cwd: root, env });
  execFileSync("git", ["add", "--all"], { cwd: root, env });
  return root;
}

const check = (cwd, ...pathspecs) =>
  spawnSync(process.execPath, [SCRIPT, ...pathspecs], { cwd, encoding: "utf8", env });

const right = {
  "run.sh": 'echo "$1"\n',
  "lib/run.bash": "true\n",
  "lib/a.mjs": "export const a = 1;\n",
  "lib/b.cjs": "module.exports = 1;\n",
  "lib/c.js": 'import a from "a";\nexport default a;\n',
  "data/a.json": '{ "a": 1 }\n',
};

test("files that their parsers can read pass, at any depth", (t) => {
  const { status, stdout } = check(
    repositoryWith(t, right),
    "*.sh",
    "*.bash",
    "*.mjs",
    "*.cjs",
    "*.js",
    "*.json",
  );
  assert.equal(stdout, "source-syntax: 6 file(s) checked, 0 problem(s).\n");
  assert.equal(status, 0);
});

for (const [file, text] of [
  ["lib/bad.sh", "if true; then\n"],
  ["lib/bad.mjs", "export const = 1;\n"],
  ["lib/bad.js", 'import a from "a";\nconst = 1;\n'],
  ["lib/bad.json", '{ "a": }\n'],
]) {
  test(`${file} is named with the message of its parser`, (t) => {
    const { status, stderr } = check(repositoryWith(t, { ...right, [file]: text }), "lib/*");
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`^source-syntax: ${file}: .+`, "mu"));
    assert.doesNotMatch(stderr, /lib\/a\.mjs/u);
  });
}

test("every bad file is named in one run", (t) => {
  const root = repositoryWith(t, { "a.json": "{", "b.json": "[" });
  const { stderr } = check(root, "*.json");
  assert.match(stderr, /a\.json: /u);
  assert.match(stderr, /b\.json: /u);
});

test("a name that looks like an option is still a file", (t) => {
  const { status, stderr } = check(repositoryWith(t, { "-n.sh": "if true; then\n" }), "*.sh");
  assert.equal(status, 1);
  assert.match(stderr, /-n\.sh: /u);
});

test("a pathspec that matches nothing fails, because a check of no files proves nothing", (t) => {
  const { status, stderr } = check(repositoryWith(t, right), "*.json", "scripts/*.mjs");
  assert.equal(status, 1);
  assert.match(stderr, /scripts\/\*\.mjs: no tracked file in the working tree matches/u);
});

test("a tracked file that the working tree deleted is left out", (t) => {
  const root = repositoryWith(t, { ...right, "gone.json": "{" });
  rmSync(path.join(root, "gone.json"));
  assert.equal(check(root, "*.json").status, 0);
});

test("a pathspec whose only match is deleted fails, because nothing was read", (t) => {
  const root = repositoryWith(t, { ...right, "scripts/gone.json": "{}" });
  rmSync(path.join(root, "scripts/gone.json"));
  const { status, stderr } = check(root, "*.mjs", "scripts/*");
  assert.equal(status, 1);
  assert.match(stderr, /scripts\/\*: no tracked file in the working tree matches/u);
});

test("a kind of file without a parser fails instead of passing unread", (t) => {
  const { status, stderr } = check(repositoryWith(t, { "a.py": "def" }), "*.py");
  assert.equal(status, 1);
  assert.match(stderr, /a\.py: no parser/u);
});

test("no pathspec, or no repository, is an error", (t) => {
  const outside = mkdtempSync(path.join(tmpdir(), "source-syntax-outside-"));
  t.after(() => rmSync(outside, { force: true, recursive: true }));
  assert.equal(check(outside).status, 2);
  const { status, stderr } = check(outside, "*.sh");
  assert.notEqual(status, 0);
  assert.match(stderr, /git could not list/u);
});
