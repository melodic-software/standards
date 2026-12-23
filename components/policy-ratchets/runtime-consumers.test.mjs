import assert from "node:assert/strict";
import test from "node:test";

import { collectGitBinaryPaths, evaluatePolicyRatchets } from "./check-policy-ratchets.mjs";
import { decodeBidiCandidateBytes, isBinaryPath } from "./lib/code-scanners.mjs";

test("the functions ci-workflows check-policy-ratchets loads at run time keep their paths, names and results", () => {
  const path = "src/a.mjs";
  const bytes = new TextEncoder().encode("export function f(a, b, c) { return a + b + c; }\n");
  assert.equal(isBinaryPath(path), false);
  assert.equal(isBinaryPath("logo.png"), true);
  assert.deepEqual(collectGitBinaryPaths(import.meta.dirname, [path], ""), new Set());
  const file = { path, content: decodeBidiCandidateBytes(bytes), bytes };
  const result = evaluatePolicyRatchets({
    files: [file],
    bidiFiles: [file],
    gitBinaryPaths: new Set(),
    ratchets: { maxParams: 2 },
    mode: "enforcing",
    configPath: "automation.json",
  });
  assert.equal(result.ok, false);
  assert.equal(result.mode, "enforcing");
  assert.deepEqual(
    result.blockingFindings.map(({ rule, file: name, line }) => [rule, name, line]),
    [["max-params", path, 1]],
  );
  assert.deepEqual(result.advisoryFindings, []);
  assert.equal(result.mutationReport.status, "skip");
});
