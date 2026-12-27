import assert from "node:assert/strict";
import test from "node:test";

import { fetchText, fetchTextOrNull, readCompositeScript } from "./lockstep-github.mjs";

const URL_READ = "https://api.github.com/repos/octo/example/contents/file";
const respond = (status, headers = {}) => new Response("content", { status, headers });

async function read(responses, fetcher = fetchText) {
  const remaining = [...responses];
  const waits = [];
  const transport = {
    fetchImpl: async () => remaining.shift(),
    wait: async (ms) => waits.push(ms),
  };
  const [result] = await Promise.allSettled([fetcher(URL_READ, transport)]);
  return {
    text: result.value,
    error: result.reason?.message,
    waits,
    unusedResponses: remaining.length,
  };
}

test("a refusal that a retry cannot change is reported after one request, with its fix", async () => {
  for (const [status, fix] of [
    [401, /HTTP 401, attempts: 1\. .*Fix: set LOCKSTEP_GITHUB_TOKEN/u],
    [403, /HTTP 403, attempts: 1\. .*Fix: set LOCKSTEP_GITHUB_TOKEN/u],
    [404, /HTTP 404\. .*Fix: correct the path/u],
  ]) {
    const { error, waits, unusedResponses } = await read([respond(status), respond(200)]);
    assert.match(error, fix);
    assert.deepEqual({ waits, unusedResponses }, { waits: [], unusedResponses: 1 });
  }
});

test("a rate limit is waited out for as long as Retry-After asks", async () => {
  for (const status of [403, 429]) {
    const limited = respond(status, { "retry-after": "7" });
    const { text, waits } = await read([limited, respond(200)]);
    assert.deepEqual({ text, waits }, { text: "content", waits: [7000] });
  }
});

test("a server error is retried, and the last one is reported", async () => {
  assert.deepEqual((await read([respond(502), respond(200)])).waits, [2000]);
  const { error, waits } = await read([respond(502), respond(502), respond(503)]);
  assert.match(error, /HTTP 503, attempts: 3\. .*Fix: run this check again later/u);
  assert.deepEqual(waits, [2000, 4000]);
});

test("a missing file is null for a caller that asks for it", async () => {
  assert.equal((await read([respond(404)], fetchTextOrNull)).text, null);
});

test("the composite script is its entry file and every module of its own directory", async () => {
  const files = {
    "run.sh": [
      "for _lib in \\",
      "  ../gh-api.sh \\",
      "  title-rule.sh \\",
      "  linkage-contract.sh; do",
      '  source_sibling "$_lib"',
      "done",
    ].join("\n"),
    "title-rule.sh": "title rule",
    "linkage-contract.sh": "linkage contract",
  };
  const reads = [];
  const script = await readCompositeScript(async (file) => {
    reads.push(file);
    return files[file];
  });
  assert.deepEqual(reads, Object.keys(files));
  assert.equal(script, Object.values(files).join("\n"));
});

test("a composite in one file is read as it is", async () => {
  const entry = 'source "$directory/title-rule.sh"\n';
  assert.equal(await readCompositeScript(async () => entry), entry);
});
