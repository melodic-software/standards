import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "./lib/biome-complexity-staged.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const COMPLEXITY_CFG = path.join(REPO_ROOT, "components/biome/biome-complexity.json");
const BASE_CFG = path.join(REPO_ROOT, "components/biome/biome.json");

const COMPLEX_FN = `export function complex(a: number, b: number, c: number, d: number, e: number, f: number): number {
  let out = 0;
  if (a > 0) {
    if (b > 0) {
      if (c > 0) {
        if (d > 0) {
          if (e > 0) {
            out += f;
          }
        }
      }
    }
  }
  return out;
}
`;

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "standards-biome-ratchet-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
  fs.writeFileSync(
    path.join(dir, "biome.json"),
    JSON.stringify({ root: true, extends: [BASE_CFG] }, null, 2),
    "utf8",
  );
  execFileSync("git", ["add", "biome.json"], { cwd: dir, env });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, env });
  return { dir, env };
}

test("diff-ratcheted biome complexity fails new violations, allows unchanged legacy counts, and fails increases", () => {
  const { dir, env } = makeTempRepo();
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    const runEnv = { ...process.env, BIOME_COMPLEXITY_CONFIG: COMPLEXITY_CFG };

    fs.writeFileSync(path.join(dir, "clean.ts"), "export const ok = (x: number) => x + 1;\n");
    assert.equal(main(["clean.ts"], runEnv), 0, "clean file passes");

    fs.writeFileSync(path.join(dir, "bad.ts"), COMPLEX_FN);
    assert.equal(main(["bad.ts"], runEnv), 1, "new file with complexity violation fails");

    execFileSync("git", ["add", "bad.ts"], { cwd: dir, env });
    execFileSync("git", ["commit", "-q", "-m", "legacy baseline"], { cwd: dir, env });

    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `${COMPLEX_FN}\nexport const helper = (n: number) => n * 2;\n`,
    );
    assert.equal(
      main(["bad.ts"], runEnv),
      0,
      "touching legacy file without increasing violations passes",
    );

    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `${COMPLEX_FN}\nexport const second = (a: number, b: number, c: number, d: number, e: number, f: number) => a + b + c + d + e + f;\n`,
    );
    assert.equal(main(["bad.ts"], runEnv), 1, "increasing findings in legacy file fails");
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
