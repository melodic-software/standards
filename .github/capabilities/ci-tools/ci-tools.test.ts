import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveToolSpec, TOOL_SPECS } from "./install-tool.ts";

test("resolveToolSpec returns verified pinned SHA-256 specs and rejects unknown tools", () => {
  for (const name of Object.keys(TOOL_SPECS)) {
    const spec = resolveToolSpec(name);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/u);
    assert.ok(spec.url.startsWith("https://"));
  }
  assert.throws(() => resolveToolSpec("unknown-tool"), /Unsupported tool/u);
});
