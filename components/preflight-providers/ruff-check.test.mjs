import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { hasRepoRuffConfig, runRuffCheck } from "./ruff-check.mjs";

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), "standards-ruff-check-"));
}

test("hasRepoRuffConfig ignores pyproject.toml without [tool.ruff] section", () => {
  const dir = makeTempDir();
  try {
    writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
      "utf8",
    );
    assert.equal(hasRepoRuffConfig(dir), false);

    writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project]\nname = "demo"\n\n[tool.ruff.lint]\nselect = ["F"]\n',
      "utf8",
    );
    assert.equal(hasRepoRuffConfig(dir), true);

    writeFileSync(path.join(dir, "pyproject.toml"), "[tool.ruff]\nline-length = 100\n", "utf8");
    assert.equal(hasRepoRuffConfig(dir), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hasRepoRuffConfig recognizes ruff.toml and .ruff.toml", () => {
  for (const filename of ["ruff.toml", ".ruff.toml"]) {
    const dir = makeTempDir();
    try {
      writeFileSync(path.join(dir, filename), "line-length = 88\n", "utf8");
      assert.equal(hasRepoRuffConfig(dir), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("runRuffCheck falls back to standards/ruff.toml when pyproject.toml has no [tool.ruff]", async (t) => {
  const dir = makeTempDir();
  try {
    writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
      "utf8",
    );
    writeFileSync(
      path.join(dir, "app.py"),
      'import subprocess\n\n\ndef run_git(arg: str) -> None:\n    subprocess.run(["/usr/bin/git", arg], check=False)  # noqa: S603\n',
      "utf8",
    );
    const withNoqa = await runRuffCheck({ repoRoot: dir, files: ["app.py"], env: process.env });
    if (withNoqa.length === 1 && withNoqa[0].rule === "tool-unavailable") {
      t.skip("ruff not installed");
      return;
    }
    assert.deepEqual(withNoqa, []);

    writeFileSync(
      path.join(dir, "app.py"),
      'import subprocess\n\n\ndef run_git(arg: str) -> None:\n    subprocess.run(["/usr/bin/git", arg], check=False)\n',
      "utf8",
    );
    const withoutNoqa = await runRuffCheck({ repoRoot: dir, files: ["app.py"], env: process.env });
    assert.ok(
      withoutNoqa.some((d) => d.rule === "S603"),
      `expected S603 from standards/ruff.toml, got ${JSON.stringify(withoutNoqa)}`,
    );

    writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[project]\nname = "demo"\n\n[tool.ruff.lint]\nselect = ["F"]\n',
      "utf8",
    );
    const localConfig = await runRuffCheck({ repoRoot: dir, files: ["app.py"], env: process.env });
    assert.deepEqual(localConfig, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
