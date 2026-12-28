import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { commitFiles, useRepository } from "../policy-ratchets/test-repository.mjs";
import { main, runCheck, SCHEMA_VERSION } from "./provider.mjs";

function captureIo(stdinText = "") {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdin: Readable.from([stdinText]),
      env: {},
      stdout: {
        write(chunk) {
          stdout += chunk;
        },
      },
      stderr: {
        write(chunk) {
          stderr += chunk;
        },
      },
    },
    read: () => ({ stdout, stderr }),
  };
}

test("adr-policy preserves warning and error severity across changed-file scopes", async (t) => {
  const warning = "docs/adr/0001-share.md";
  const error = "docs/adr/0002-split.md";
  const { rootDir: repo } = useRepository(t);
  commitFiles(repo, {
    [warning]: "# Share the queue\n\n## Context\n",
    [error]: "# ADR 2 Split the queue\n",
  });
  const args = ["check", "--repo", repo, "--check", "adr-policy", "--files-stdin"];
  const advisory = captureIo(warning);
  assert.equal(await main(args, advisory.io), 0, advisory.read().stderr);
  const payload = JSON.parse(advisory.read().stdout);
  assert.equal(payload.schemaVersion, SCHEMA_VERSION);
  assert.equal(payload.diagnostics.length, 1);
  const [item] = payload.diagnostics;
  assert.equal(item.checkId, "adr-policy");
  assert.equal(item.severity, "warning");
  assert.equal(item.file, warning);
  assert.equal(item.line, 3);
  assert.match(item.remediation, /^Fix: /u);

  const all = captureIo(".github/adr-policy.json");
  assert.equal(await main(args, all.io), 1, all.read().stderr);
  const { diagnostics } = JSON.parse(all.read().stdout);
  assert.deepEqual(diagnostics[0], item);
  assert.equal(diagnostics[1].severity, "error");
  assert.equal(diagnostics[1].file, error);
  writeFileSync(path.join(repo, error), "# Split the queue\n");
  for (const files of [[error], [], ["README.md"]]) {
    assert.deepEqual(await runCheck({ checkId: "adr-policy", repoRoot: repo, files }), []);
  }
});

test("adr-policy keeps missing history notes outside the provider diagnostics", async () => {
  const repo = path.resolve(import.meta.dirname, "../adr-policy/fixtures/good");
  const io = captureIo(".github/adr-policy.json");
  const code = await main(
    ["check", "--repo", repo, "--check", "adr-policy", "--files-stdin"],
    io.io,
  );
  assert.equal(code, 0);
  assert.match(io.read().stderr, /adr-policy: .*\.git/u);
  assert.deepEqual(JSON.parse(io.read().stdout).diagnostics, []);
});
