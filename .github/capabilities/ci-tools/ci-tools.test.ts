import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveToolSpec, TOOL_SPECS } from "./install-tool.ts";
import { runCommandsParallel } from "./run-policies.ts";

test("resolveToolSpec returns verified pinned SHA-256 specs and rejects unknown tools", () => {
  for (const name of Object.keys(TOOL_SPECS)) {
    const spec = resolveToolSpec(name);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/u);
    assert.ok(spec.url.startsWith("https://"));
  }
  assert.throws(() => resolveToolSpec("unknown-tool"), /Unsupported tool/u);
});

test("runCommandsParallel preserves order and reports passing and failing tasks cleanly", async () => {
  const results = await runCommandsParallel(
    [
      { label: "first", cmd: process.execPath, args: ["-e", "process.stdout.write('ok-1')"] },
      {
        label: "fail",
        cmd: process.execPath,
        args: ["-e", "process.stderr.write('boom'); process.exit(2)"],
      },
      { label: "third", cmd: process.execPath, args: ["-e", "process.stdout.write('ok-3')"] },
    ],
    2,
  );
  assert.deepEqual(
    results.map(({ label, status, output }) => ({ label, status, output })),
    [
      { label: "first", status: 0, output: "ok-1" },
      { label: "fail", status: 2, output: "boom" },
      { label: "third", status: 0, output: "ok-3" },
    ],
  );
});
