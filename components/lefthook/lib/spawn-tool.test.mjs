import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";

import { spawnTool } from "./spawn-tool.mjs";

const ONLY_A_SHELL_FINDS_THIS = "command";
const ARGUMENTS = ["a b", "$(exit 3)", "*", "[id].ts", 'say "hi"', "it's"];

test("on Windows a program that only the shell finds starts with unchanged arguments", () => {
  const { status, stdout } = spawnTool(
    ONLY_A_SHELL_FINDS_THIS,
    ["printf", "%s\\n", ...ARGUMENTS],
    { encoding: "utf8" },
    "win32",
  );
  assert.equal(status, 0);
  assert.deepEqual(stdout.trimEnd().split("\n"), ARGUMENTS);
});

test("on Windows the shell finds a program by a path with backslashes", () => {
  const windowsPath = process.execPath.replaceAll("/", "\\");
  const { status } = spawnTool(windowsPath, ["--version"], { encoding: "utf8" }, "win32");
  assert.equal(status, 0);
});

test("a program that nothing finds is an error on every platform", () => {
  for (const platform of ["linux", "win32"]) {
    const { error, status } = spawnTool("no-such-tool", [], { encoding: "utf8" }, platform);
    assert.equal(error?.code, "ENOENT", platform);
    assert.notEqual(status, 0, platform);
  }
});

test("a program that Node finds starts without the shell", () => {
  const { status, stdout } = spawnTool(
    process.execPath,
    ["--version"],
    { encoding: "utf8", env: { PATH: "" } },
    "win32",
  );
  assert.equal(status, 0);
  assert.equal(stdout.trim(), process.version);
});
